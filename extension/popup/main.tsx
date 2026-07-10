import { render } from 'preact';
import { Popup } from './Popup';
import './popup.css';

// Popup Preact bootstrap (T9). The full popup — global/per-site toggles, character gallery,
// settings, editable quota meter, restore-all, privacy switch, and proxy-status — lives in
// Popup.tsx; controls persist via the T5 §5 messages (api.ts).
const root = document.getElementById('app');
if (root) render(<Popup />, root);
