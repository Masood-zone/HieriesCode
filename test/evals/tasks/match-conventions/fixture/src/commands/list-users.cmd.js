// Usage: node cli.js list-users
export default {
  name: 'list-users',
  summary: 'Print every user',
  run(_args, { userStore, out }) {
    for (const u of userStore.load()) out(`${u.id}\t${u.name}`);
  },
};
