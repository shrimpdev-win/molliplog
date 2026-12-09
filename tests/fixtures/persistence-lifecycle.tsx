import { createRoot } from 'react-dom/client';
import { IndexedBackend, Repository } from '../../src/lib/repository';
import { initialData } from '../../src/state/defaults';
import { usePersistentState } from '../../src/state/persistence';
import type { Data } from '../../src/state/types';

const backend = await IndexedBackend.open(`lifecycle-${crypto.randomUUID()}`);
const repository = new Repository(backend, backend.databaseName);
await repository.save(initialData(), 0);
const loaded = await repository.load();
const originalWrite = backend.write.bind(backend);
const control = { hold: false, held: false, release: () => {}, fail: false, writes: 0 };
backend.write = async (...args) => {
  if (control.fail) throw new DOMException('Fixture quota', 'QuotaExceededError');
  const saved = await originalWrite(...args);
  control.writes++;
  if (control.hold) {
    control.hold = false;
    await new Promise<void>(resolve => { control.held = true; control.release = () => { control.held = false; resolve(); }; });
  }
  return saved;
};
const replaced = () => {};
function Fixture() {
  const persistent = usePersistentState(loaded, repository, replaced);
  Object.assign(window, { lifecycle: {
    control,
    dispatch: persistent.dispatch,
    theme: (theme: Data['settings']['theme']) => persistent.dispatch({ type: 'settings', patch: { theme } }),
    state: persistent.getState,
    prepareClose: persistent.prepareClose,
    finishClose: persistent.finishClose,
    flush: persistent.flushData,
    stored: () => backend.read(),
    snapshots: () => backend.listSnapshotSummaries(),
  } });
  return <><output id="status">{persistent.saveStatus}</output><output id="theme">{persistent.state.settings.theme}</output><output id="guard">{String(persistent.replacing)}</output></>;
}
createRoot(document.getElementById('fixture')!).render(<Fixture />);
