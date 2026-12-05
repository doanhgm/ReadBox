export const extensions = ['epub', 'pdf', 'mobi', 'prc', 'azw3', 'txt', 'md', 'html', 'htm', 'fb2', 'cbz'];
export const extension = name => name.split('.').pop()?.toLowerCase();
const db = new Promise((resolve, reject) => {
  const request = indexedDB.open('readbox-library', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('books', {keyPath:'id'});
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
async function query(mode, fn) {
  const database = await db;
  return new Promise((resolve, reject) => {
    const tx = database.transaction('books', mode);
    const request = fn(tx.objectStore('books'));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error ?? new Error('Không lưu được dữ liệu'));
  });
}
export const allBooks = () => query('readonly', store => store.getAll());
export const saveBook = item => query('readwrite', store => store.put(item));
export const deleteBook = id => query('readwrite', store => store.delete(id));
export function readSettings() {
  try { return JSON.parse(localStorage.getItem('readbox-settings') ?? '{}'); } catch { return {}; }
}
export function writeSettings(value) { localStorage.setItem('readbox-settings', JSON.stringify(value)); }
export function readProgress(id) {
  try { return JSON.parse(localStorage.getItem('readbox-progress:' + id) ?? '{}'); } catch { return {}; }
}
export function writeProgress(id, value) { localStorage.setItem('readbox-progress:' + id, JSON.stringify(value)); }
