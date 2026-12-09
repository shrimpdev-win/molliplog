/** 숫자마다 같은 폭을 준다. 초가 바뀔 때 큰 시계 글자가 좌우로 흔들리지 않는다 */
export function Digits({ text }: { text: string }) {
  return (
    <>
      {[...text].map((ch, i) => (
        <span key={i} className={ch >= '0' && ch <= '9' ? 'dg' : ch === '+' || ch === '-' || ch === '−' ? 'dg-sign' : 'dg-sep'}>
          {ch}
        </span>
      ))}
    </>
  );
}
