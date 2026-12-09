import type { Page } from '@playwright/test';
import type { Data } from '../../src/state/types';

/** 앱 안의 확인 창(브라우저 기본 confirm 대신)에서 확인 버튼을 누른다 */
export async function acceptConfirm(page: Page): Promise<void> {
  await page.getByRole('alertdialog').locator('.confirm-foot .btn').last().click();
}

export async function readStoredData(page: Page): Promise<Data | null> {
  return page.evaluate(() => new Promise<Data | null>((resolve, reject) => {
    const open = indexedDB.open('molliplog-v2');
    let absent = false;
    // A read probe can beat app bootstrap in WebKit. Never create an empty v1
    // database: that would change the schema the application is about to open.
    open.onupgradeneeded = () => { absent = true; open.transaction?.abort(); };
    open.onerror = (event) => {
      if (absent) { event.preventDefault(); resolve(null); }
      else reject(open.error);
    };
    open.onsuccess = () => {
      const database = open.result;
      if (!database.objectStoreNames.contains('state')) { database.close(); resolve(null); return; }
      const request = database.transaction('state').objectStore('state').get('current');
      request.onsuccess = () => { database.close(); resolve(request.result?.data ?? null); };
      request.onerror = () => { database.close(); reject(request.error); };
    };
  }));
}
