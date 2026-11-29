import type { ButtonHTMLAttributes } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'text' | 'icon';
export type ButtonSize = 'sm' | 'md' | 'lg';

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

/**
 * 基础按钮边界：页面只组合语义变体，不再依赖父容器下的所有 button 来上色。
 * 后续接入 Radix / React Aria 时，复杂交互可在这个边界内替换。
 */
export function Button({
  variant = 'secondary',
  size = 'md',
  className = '',
  type = 'button',
  ...props
}: Props) {
  const classes = ['ui-button', `ui-button-${variant}`, `ui-button-${size}`, className]
    .filter(Boolean)
    .join(' ');
  return <button {...props} type={type} className={classes} />;
}
