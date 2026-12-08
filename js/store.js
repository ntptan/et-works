// state กลางของแอป (เก็บไว้ที่เดียว ทุกหน้าอ่าน/เขียนผ่าน object นี้)
export const store = {
  user: null,
  projects: [],
  projectRoles: new Map(),   // project_id → 'admin' | 'member'
  isAdmin: false,            // เป็น admin อย่างน้อย 1 project
  currentProject: null,
  currentProjectRole: null,
  currentPage: 'home',
};

export const PAGES_ADMIN = ['home', 'records', 'dashboard', 'schedule'];

// เก็บ/อ่านค่าที่จำไว้ต่อ user
export function remember(key, value) {
  if (store.user?.id) localStorage.setItem('etworks_' + key + '_' + store.user.id, value);
}
export function recall(key) {
  return store.user?.id ? localStorage.getItem('etworks_' + key + '_' + store.user.id) : null;
}
