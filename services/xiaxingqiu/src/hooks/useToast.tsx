import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';

interface ToastValue {
  show: (text: string) => void;
}

const ToastContext = createContext<ToastValue>({ show: () => {} });

export function ToastProvider({ children }: { children: ReactNode }) {
  const [text, setText] = useState('');
  const [key, setKey] = useState(0);
  // 每条 toast 一个编号：旧 toast 的定时器只清自己那条，
  // 间隔 <2.2s 连弹两条时，前一条的定时器不能把后一条提前清掉。
  const seqRef = useRef(0);

  const show = useCallback((t: string) => {
    seqRef.current += 1;
    const id = seqRef.current;
    setText(t);
    setKey(id);
    window.setTimeout(() => {
      if (seqRef.current === id) setText('');
    }, 2200);
  }, []);

  const value = useMemo(() => ({ show }), [show]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      {text ? (
        <div className="toast" key={key}>
          {text}
        </div>
      ) : null}
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext).show;
}
