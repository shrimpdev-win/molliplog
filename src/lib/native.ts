import { invoke as invokeTauri } from '@tauri-apps/api/core';
import { translateError } from '../i18n';

/** Tauri keeps its original error shape; only recognized display messages change. */
export async function invoke<T>(...args: Parameters<typeof invokeTauri>): Promise<T> {
  try { return await invokeTauri<T>(...args); }
  catch (error) { throw typeof error === 'string' ? translateError(error) : error; }
}
