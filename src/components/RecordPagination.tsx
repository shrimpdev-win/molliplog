import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useId, useState, type FormEvent } from 'react';

export function RecordPagination({ current, pages, onChange }: { current: number; pages: number; onChange: (page: number) => void }) {
  useLocale();
  const [destination, setDestination] = useState(String(current + 1));
  const [error, setError] = useState('');
  const errorId = useId();
  useEffect(() => { setDestination(String(current + 1)); setError(''); }, [current, pages]);
  const jump = (event: FormEvent) => {
    event.preventDefault();
    const number = Number(destination);
    if (!/^\d+$/.test(destination.trim()) || !Number.isInteger(number) || number < 1 || number > pages) {
      setError(tr("1부터 {0}까지의 페이지를 입력해 주세요.", pages)); return;
    }
    setError(''); onChange(number - 1);
  };
  return <div className="record-pagination">
    <nav className="result-pagination" aria-label={tr("기록 페이지")}>
      <button className="btn small" disabled={!current} onClick={() => onChange(current - 1)}>{tr("이전 기록")}</button>
      <span className="result-page-status" role="status">{current + 1} / {pages}</span>
      <button className="btn small" disabled={current + 1 >= pages} onClick={() => onChange(current + 1)}>{tr("다음 기록")}</button>
    </nav>
    {pages > 5 && <form className="record-page-jump" onSubmit={jump} noValidate>
      <label>{tr("페이지 이동")}<input className="text-input" aria-label={tr("이동할 기록 페이지")} inputMode="numeric" value={destination}
        aria-invalid={!!error} aria-describedby={error ? errorId : undefined}
        onChange={event => { setDestination(event.target.value); setError(''); }} /></label>
      <button className="btn small" type="submit">{tr("이동")}</button>
      {error && <p id={errorId} role="alert">{error}</p>}
    </form>}
  </div>;
}
