import { beforeEach, expect, test, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('../src/lib/platform', () => ({ isDesktopApp: true }));
import { packFileSources, withNativePackFiles } from '../src/lib/packPicker';

beforeEach(() => invoke.mockReset());

test('cancel does not read a file or change an existing library', async () => {
  invoke.mockResolvedValue([]);
  const consume = vi.fn();
  await withNativePackFiles('sound', consume);
  expect(consume).not.toHaveBeenCalled();
  expect(invoke.mock.calls).toEqual([['choose_pack_files', { kind: 'sound' }]]);
});

test('selected files are read lazily, with Unicode names and binary bytes preserved', async () => {
  const bytes = new TextEncoder().encode('{"name":"한글"}').buffer;
  invoke.mockImplementation(async (cmd: string) => cmd === 'choose_pack_files'
    ? [{ id: '12', name: '첫 번째.json' }, { id: '13', name: '두 번째.json' }]
    : cmd === 'read_pack_file' ? bytes : undefined);
  await withNativePackFiles('character', async files => {
    expect(invoke).toHaveBeenCalledTimes(1);
    const file = await files[0].read();
    expect(file.name).toBe('첫 번째.json'); expect(await file.text()).toBe('{"name":"한글"}');
    // Unused selections must be released too, without reading their contents.
  });
  expect(invoke.mock.calls).toEqual([
    ['choose_pack_files', { kind: 'character' }], ['read_pack_file', { id: '12' }], ['release_pack_files', { ids: ['12', '13'] }],
  ]);
});

test('native failures reach the caller and failed decoding releases all selected files', async () => {
  invoke.mockRejectedValueOnce('파일 선택 창을 열지 못했어요: test');
  await expect(withNativePackFiles('sound', async () => {})).rejects.toThrow('파일 선택 창을 열지 못했어요');
  invoke.mockResolvedValueOnce([{ id: '1', name: 'test.json' }]).mockResolvedValueOnce(undefined);
  await expect(withNativePackFiles('sound', async () => { throw new Error('손상된 팩'); })).rejects.toThrow('손상된 팩');
  expect(invoke).toHaveBeenLastCalledWith('release_pack_files', { ids: ['1'] });
});

test('a read failure also releases remaining selections', async () => {
  invoke.mockResolvedValueOnce([{ id: '2', name: 'test.json' }]).mockRejectedValueOnce('파일을 읽지 못했어요').mockResolvedValueOnce(undefined);
  await expect(withNativePackFiles('character', async files => { await files[0].read(); })).rejects.toThrow('파일을 읽지 못했어요');
  expect(invoke).toHaveBeenLastCalledWith('release_pack_files', { ids: ['2'] });
});

test('browser files use the same import pipeline without a native command', async () => {
  const file = new File(['{}'], 'web.json');
  const sources = packFileSources([file]);
  expect(await sources[0].read()).toBe(file);
  expect(invoke).not.toHaveBeenCalled();
});

test('per-file native selection errors fail only that item and release valid handles', async () => {
  const bytes = new TextEncoder().encode('ok').buffer;
  invoke.mockImplementation(async (cmd: string) => cmd === 'choose_pack_files'
    ? [
      { id: '7', name: 'valid.png' },
      { id: '', name: 'huge.png', error: '10MB 이하의 이미지를 골라 주세요.' },
    ]
    : cmd === 'read_pack_file' ? bytes : undefined);
  await withNativePackFiles('background', async files => {
    expect(files.map(f => f.name)).toEqual(['valid.png', 'huge.png']);
    expect((await files[0].read()).name).toBe('valid.png');
    await expect(files[1].read()).rejects.toThrow('10MB 이하의 이미지를 골라 주세요.');
  });
  expect(invoke).toHaveBeenLastCalledWith('release_pack_files', { ids: ['7'] });
});
