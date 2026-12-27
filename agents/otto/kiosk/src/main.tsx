import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { DeviceEnrollmentGate } from './components/DeviceEnrollmentGate';
import { startSoftReload } from './lib/softReload';
import { startKioskHeartbeat } from './firebase';
import { applySavedSkin } from './lib/skins';
import { labLights } from './store/labLights';
import './styles/theme.css';

// A local dev build keeps the mouse pointer (the wall hides it everywhere; see theme.css).
if (import.meta.env.DEV) document.documentElement.classList.add('dev');

// Apply the saved skin before first paint so the kiosk never flashes the default theme.
applySavedSkin();

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');

createRoot(root).render(
  <StrictMode>
    <DeviceEnrollmentGate><App /></DeviceEnrollmentGate>
  </StrictMode>,
);

// Auto-pick up new deploys so the always-on kiosk never sits on a stale build.
startSoftReload();

// Check in with Otto's functions so the status report (and Life's Swarm health page) sees the kiosk alive.
startKioskHeartbeat();

// Backstop: if the last session left a puzzle lab driving the ceiling lights (reload, deploy,
// crash), put the room back the way it was before the lab.
labLights.recover();
