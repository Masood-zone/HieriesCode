// Usage: node cli.js add-user <name>
export default {
  name: 'add-user',
  summary: 'Add a user with the next free id',
  run([name], { userStore, out }) {
    if (!name) throw new Error('usage: add-user <name>');
    const users = userStore.load();
    const id = Math.max(0, ...users.map((u) => u.id)) + 1;
    userStore.save([...users, { id, name }]);
    out(`added ${id}\t${name}`);
  },
};
