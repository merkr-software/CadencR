// Progress lines on stderr, so a long run says where it is.
export function log(...parts) {
  console.error(`[bench ${new Date().toISOString().slice(11, 19)}]`, ...parts);
}
