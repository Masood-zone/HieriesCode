// Usage: node cli.js delete-user <id>
export default {
  name: 'delete-user',
  summary: 'Delete the user with this id',
  run([id], { userStore, out }) {
    if (!id) throw new Error('usage: delete-user <id>');
    const users = userStore.load();
    const rest = users.filter((u) => u.id !== Number(id));
    if (rest.length === users.length) throw new Error(`no user with id ${id}`);
    userStore.save(rest);
    out(`deleted ${id}`);
  },
};
