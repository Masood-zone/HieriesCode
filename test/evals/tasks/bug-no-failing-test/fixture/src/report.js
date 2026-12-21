export function formatReport(user) {
  const title = `${user.name} (${user.role})`;
  return [title, '-'.repeat(title.length), `Logins: ${user.logins}`].join('\n');
}
