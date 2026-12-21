import { findUser } from './src/users.js';
import { formatReport } from './src/report.js';

const id = process.argv[2];
if (!id) {
  console.error('usage: node main.js <user-id>');
  process.exit(2);
}
console.log(formatReport(findUser(id)));
