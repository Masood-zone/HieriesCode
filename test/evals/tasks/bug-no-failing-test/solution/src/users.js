const USERS = [
  { id: 1, name: 'Ada Lovelace', role: 'admin', logins: 42 },
  { id: 2, name: 'Grace Hopper', role: 'editor', logins: 17 },
  { id: 3, name: 'Alan Turing', role: 'viewer', logins: 3 },
];

export function allUsers() {
  return USERS.slice();
}

export function findUser(id) {
  return USERS.find((u) => u.id === Number(id));
}
