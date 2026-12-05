// Los libros se guardan dentro del propio dispositivo (IndexedDB).
let dbp;
function db() {
  if (!dbp) dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open('lector', 2);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('books')) d.createObjectStore('books', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('files')) d.createObjectStore('files');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => { dbp = null; reject(r.error); };
  });
  return dbp;
}

async function run(stores, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(stores, mode);
    const req = fn(t);
    t.oncomplete = () => resolve(req && req.result);
    t.onerror = t.onabort = () => reject(t.error);
  });
}

export const getAllBooks = () => run('books', 'readonly', t => t.objectStore('books').getAll());
export const getBook = id => run('books', 'readonly', t => t.objectStore('books').get(id));
export const putBook = book => run('books', 'readwrite', t => t.objectStore('books').put(book));
export const getFile = id => run('files', 'readonly', t => t.objectStore('files').get(id));
export const saveBookWithFile = (book, data) => run(['books', 'files'], 'readwrite', t => {
  t.objectStore('files').put(data, book.id);
  t.objectStore('books').put(book);
});
export const deleteBook = id => run(['books', 'files'], 'readwrite', t => {
  t.objectStore('files').delete(id);
  t.objectStore('books').delete(id);
});
