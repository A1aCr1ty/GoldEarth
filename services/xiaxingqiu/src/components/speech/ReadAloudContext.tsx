import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

export type ReadAloudStatus = 'idle' | 'playing' | 'paused' | 'ended';

export interface ReadAloudState {
  status: ReadAloudStatus;
  postId: string | null;
  title: string;
  text: string;
  /** 原生朗读没有可靠的时间轴，这里按文本边界估算。 */
  progress: number;
}

interface SpeechChunk {
  text: string;
  start: number;
}

interface ReadAloudValue {
  isSupported: boolean;
  state: ReadAloudState;
  start: (postId: string, title: string, text: string) => void;
  pause: () => void;
  resume: () => void;
  stop: () => void;
}

const INITIAL_STATE: ReadAloudState = {
  status: 'idle',
  postId: null,
  title: '',
  text: '',
  progress: 0,
};

const MAX_CHUNK_LENGTH = 220;

function getSpeechSynthesis(): SpeechSynthesis | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  return window.speechSynthesis;
}

function splitSpeechText(value: string): SpeechChunk[] {
  const text = value.replace(/[\u200B\uFEFF]/g, '').trim();
  const chunks: SpeechChunk[] = [];

  for (let cursor = 0; cursor < text.length;) {
    const maxEnd = Math.min(cursor + MAX_CHUNK_LENGTH, text.length);
    let end = maxEnd;

    if (maxEnd < text.length) {
      const sample = text.slice(cursor, maxEnd);
      const breakAt = Math.max(
        sample.lastIndexOf('。'),
        sample.lastIndexOf('！'),
        sample.lastIndexOf('？'),
        sample.lastIndexOf('；'),
        sample.lastIndexOf('\n'),
        sample.lastIndexOf('.'),
        sample.lastIndexOf('!'),
        sample.lastIndexOf('?'),
        sample.lastIndexOf(';'),
      );
      if (breakAt >= Math.floor(sample.length * 0.45)) end = cursor + breakAt + 1;
    }

    const rawChunk = text.slice(cursor, end);
    const leadingWhitespace = rawChunk.search(/\S/);
    const start = cursor + (leadingWhitespace < 0 ? 0 : leadingWhitespace);
    const chunkText = rawChunk.trim();
    if (chunkText) chunks.push({ text: chunkText, start });
    cursor = end;
  }

  return chunks;
}

const ReadAloudContext = createContext<ReadAloudValue | null>(null);

export function ReadAloudProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ReadAloudState>(INITIAL_STATE);
  const [isSupported] = useState(() =>
    typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window,
  );
  const stateRef = useRef(state);
  const sessionRef = useRef(0);
  const chunksRef = useRef<SpeechChunk[]>([]);
  const currentUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const speakChunk = useCallback((session: number, index: number) => {
    const synth = getSpeechSynthesis();
    const current = stateRef.current;
    const chunk = chunksRef.current[index];
    if (!synth || session !== sessionRef.current || !current.postId) return;

    if (!chunk) {
      currentUtteranceRef.current = null;
      setState((previous) => previous.postId === current.postId ? { ...previous, status: 'ended', progress: 1 } : previous);
      return;
    }

    const utterance = new SpeechSynthesisUtterance(chunk.text);
    utterance.lang = 'zh-CN';
    utterance.rate = 1;
    utterance.volume = 1;
    const voices = synth.getVoices();
    const voice = voices.find((item) => /^zh(?:-|_)(cn|hans)/i.test(item.lang))
      || voices.find((item) => item.lang.toLowerCase().startsWith('zh'));
    if (voice) utterance.voice = voice;

    utterance.onboundary = (event) => {
      if (session !== sessionRef.current) return;
      const offset = typeof event.charIndex === 'number' ? event.charIndex : 0;
      setState((previous) => previous.postId === current.postId
        ? { ...previous, progress: Math.min(1, Math.max(previous.progress, (chunk.start + offset) / current.text.length)) }
        : previous);
    };
    utterance.onend = () => {
      if (session !== sessionRef.current) return;
      setState((previous) => previous.postId === current.postId
        ? { ...previous, progress: Math.min(1, (chunk.start + chunk.text.length) / current.text.length) }
        : previous);
      speakChunk(session, index + 1);
    };
    utterance.onerror = (event) => {
      if (session !== sessionRef.current || event.error === 'canceled' || event.error === 'interrupted') return;
      currentUtteranceRef.current = null;
      setState((previous) => previous.postId === current.postId ? { ...previous, status: 'ended' } : previous);
    };

    currentUtteranceRef.current = utterance;
    synth.speak(utterance);
  }, []);

  const start = useCallback((postId: string, title: string, text: string) => {
    const synth = getSpeechSynthesis();
    const cleanText = [title.trim(), text.trim()].filter(Boolean).join('。');
    if (!synth || !cleanText) return;

    sessionRef.current += 1;
    synth.cancel();
    chunksRef.current = splitSpeechText(cleanText);
    setState({ status: 'playing', postId, title: title.trim(), text: cleanText, progress: 0 });
    stateRef.current = { status: 'playing', postId, title: title.trim(), text: cleanText, progress: 0 };
    speakChunk(sessionRef.current, 0);
  }, [speakChunk]);

  const pause = useCallback(() => {
    if (stateRef.current.status !== 'playing') return;
    getSpeechSynthesis()?.pause();
    setState((previous) => ({ ...previous, status: 'paused' }));
  }, []);

  const resume = useCallback(() => {
    if (stateRef.current.status !== 'paused') return;
    getSpeechSynthesis()?.resume();
    setState((previous) => ({ ...previous, status: 'playing' }));
  }, []);

  const stop = useCallback(() => {
    sessionRef.current += 1;
    getSpeechSynthesis()?.cancel();
    currentUtteranceRef.current = null;
    chunksRef.current = [];
    stateRef.current = INITIAL_STATE;
    setState(INITIAL_STATE);
  }, []);

  useEffect(() => () => {
    sessionRef.current += 1;
    getSpeechSynthesis()?.cancel();
  }, []);

  const value = useMemo(() => ({ isSupported, state, start, pause, resume, stop }), [isSupported, pause, resume, start, state, stop]);
  return <ReadAloudContext.Provider value={value}>{children}</ReadAloudContext.Provider>;
}

export function useReadAloud(): ReadAloudValue {
  const value = useContext(ReadAloudContext);
  if (!value) throw new Error('useReadAloud must be used inside ReadAloudProvider');
  return value;
}
