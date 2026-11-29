import { useCallback, useState } from 'react';
import { deleteBeforeCaret, restoreCaret, spliceAtCaret, type TextInput } from '../composer/textEditing';

interface Options {
  value: string;
  setValue: (next: string) => void;
  inputRef: React.RefObject<TextInput | null>;
}

/**
 * 把表情面板接进任意受控输入框。
 *
 * 插入就是把 unicode 字符拼到光标处（App 的 insertTextAtSelection 也是这么做的），
 * 服务端当普通文本收——App 里表情没有任何专用接口，这功能纯客户端。
 * 退格走 deleteBeforeCaret，按字素簇删，避免把组合表情拆坏。
 */
export function useEmojiComposer({ value, setValue, inputRef }: Options) {
  const [open, setOpen] = useState(false);

  const toggle = useCallback(() => setOpen((v) => !v), []);
  const close = useCallback(() => setOpen(false), []);

  const pick = useCallback((emoji: string) => {
    const { text, caret } = spliceAtCaret(inputRef.current, value, emoji);
    setValue(text);
    restoreCaret(inputRef.current, caret);
  }, [value, setValue, inputRef]);

  const backspace = useCallback(() => {
    const { text, caret } = deleteBeforeCaret(inputRef.current, value);
    setValue(text);
    restoreCaret(inputRef.current, caret);
  }, [value, setValue, inputRef]);

  return { open, toggle, close, pick, backspace };
}
