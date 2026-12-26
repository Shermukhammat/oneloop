// Puts the office's part into a JSON file of Claude Code, takes it out, or only
// checks that it can.
const fs = require('fs');

const MARK = '.claude/office/';
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const ours = (item, part) => {
  const text = JSON.stringify(item);
  return part.some((own) => JSON.stringify(own) === text) || text.includes(MARK);
};

function takeOut(whole, part) {
  for (const [key, value] of Object.entries(part)) {
    if (key === 'office') delete whole[key];
    else if (isObject(value) && isObject(whole[key])) takeOut(whole[key], value);
    else if (Array.isArray(value) && Array.isArray(whole[key])) whole[key] = whole[key].filter((item) => !ours(item, value));
    if (whole[key] !== null && typeof whole[key] === 'object' && Object.keys(whole[key]).length === 0) delete whole[key];
  }
}

function putIn(whole, part) {
  for (const [key, value] of Object.entries(part)) {
    if (isObject(value) && key !== 'office') {
      whole[key] ??= {};
      if (!isObject(whole[key])) throw new TypeError(key);
      putIn(whole[key], value);
    } else if (Array.isArray(value)) {
      whole[key] ??= [];
      whole[key].push(...value);
    } else whole[key] = value;
  }
}

const [action, path, partPath] = process.argv.slice(2);
const part = JSON.parse(fs.readFileSync(partPath, 'utf8'));
const text = fs.existsSync(path) ? fs.readFileSync(path, 'utf8').replace(/^\uFEFF/, '') : '';
let whole;
try {
  whole = text.trim() ? JSON.parse(text) : {};
  if (!isObject(whole)) throw new TypeError(path);
  takeOut(whole, part);
  if (action !== 'remove') putIn(whole, part);
} catch {
  console.error(`${path} is not a JSON file that Claude Code would read. Mend it first.`);
  process.exit(1);
}
if (action === 'check') process.exit(0);
if (Object.keys(whole).length > 0) fs.writeFileSync(path, `${JSON.stringify(whole, null, 2)}\n`);
else if (fs.existsSync(path)) fs.unlinkSync(path);
