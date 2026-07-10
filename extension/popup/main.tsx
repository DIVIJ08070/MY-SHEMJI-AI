import { render } from 'preact';

// Popup Preact bootstrap. Foundation stub (T2): the full popup — global/per-site toggles,
// character gallery, settings, editable quota meter, restore-all, privacy switch, and
// proxy-status — lands in T9.
function App() {
  return <main style={{ padding: 16, font: '14px system-ui, sans-serif' }}>Momo — popup coming soon.</main>;
}

const root = document.getElementById('app');
if (root) render(<App />, root);
