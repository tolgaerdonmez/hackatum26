export default function groupOf(file) {
  return file.path.startsWith('src/') ? 'src' : null;
}
