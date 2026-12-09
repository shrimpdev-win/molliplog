import { createRoot } from 'react-dom/client';
import { StoreProvider, useFastClock, useStore } from '../../src/state/store';

const counts = { store: 0, clock: 0 };
Object.assign(window, { clockRenderCounts: counts });

function StoreConsumer() {
  const { todayStart, state, saveStatus } = useStore();
  counts.store += 1;
  return <output id="slow" data-save-status={saveStatus}>{todayStart} · {state.timers.length}</output>;
}

function ClockConsumer() {
  const now = useFastClock();
  counts.clock += 1;
  return <output id="fast">{now}</output>;
}

createRoot(document.getElementById('fixture')!).render(<StoreProvider><StoreConsumer /><ClockConsumer /></StoreProvider>);
