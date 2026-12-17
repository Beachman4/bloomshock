import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

export function launchChromium() {
  const executablePath = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    chromium.executablePath(),
  ].find(path => path && existsSync(path));
  return chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
}
