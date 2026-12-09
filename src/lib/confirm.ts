export interface ConfirmOptions {
  /** 묻는 말: "'집중' 타이머를 지울까요?" */
  title: string;
  /** 덧붙이는 설명 */
  message?: string;
  /** 확인 버튼 글자(기본 '확인') */
  confirmLabel?: string;
  cancelLabel?: string;
  /** 지우기처럼 되돌릴 수 없는 일이면 'danger' */
  tone?: 'danger' | 'default';
  /** Restore the action that started an asynchronous file/permission flow. */
  returnFocus?: HTMLElement | null;
}

type Handler = (options: ConfirmOptions) => Promise<boolean>;
let handler: Handler | null = null;

/** 화면에 확인 창을 그리는 쪽(ConfirmHost)이 등록한다 */
export function setConfirmHandler(next: Handler | null): void {
  handler = next;
}

/**
 * 브라우저 기본 확인 창(window.confirm) 대신 앱 안의 확인 창을 띄운다.
 * 확인 창을 그릴 화면이 아직 없으면(단위 테스트 등) 기본 확인 창으로 묻는다.
 */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  if (handler) return handler(options);
  if (typeof window === 'undefined' || typeof window.confirm !== 'function') return Promise.resolve(false);
  return Promise.resolve(window.confirm([options.title, options.message].filter(Boolean).join('\n')));
}
