import { global } from './state.js';
import { loadConfiguration, applyConfigDefaults } from './configuration.js';
import { hydrateStaticShell } from './shell.js';
import { initTheme, initTelegramMiniAppBridge, initBackendState } from './backend.js';
import { openTool } from './navigation.js';
import { showError } from './processing.js';
import { openProModal, openLegal } from './dialogs.js';
import { bindEvents, routeFromPathname } from './events.js';

document.addEventListener('DOMContentLoaded', async () => {
  try {
    initTelegramMiniAppBridge();
    initTheme();
    const cfg = await loadConfiguration();
    applyConfigDefaults(cfg);
    hydrateStaticShell();
    bindEvents();
    routeFromPathname();
    await initBackendState();
  } catch (error) {
    showError(`Unable to start the application: ${error.message}`);
  }
});

global.PureApp = {
  openProModal,
  openLegal,
  openTool,
};
