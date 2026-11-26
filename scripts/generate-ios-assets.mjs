// Builds the iOS app icon (1024px, no transparency) and splash images from the same mark as the web icons.
import sharp from 'sharp';
const mark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="#1B2A41"/><circle cx="256" cy="196" r="74" fill="#E2725B"/><path d="M0 512V356c70-74 128-102 190-70 44 22 76 26 118 2 74-42 140-16 204 58v166z" fill="#2F8F8B"/><path d="M0 512v-84c84-44 168-44 256-14s172 28 256-14v112z" fill="#FBFAF6"/></svg>`;
const set = 'ios/App/App/Assets.xcassets';
await sharp(Buffer.from(mark)).resize(1024, 1024).flatten({ background: '#1B2A41' }).png().toFile(`${set}/AppIcon.appiconset/AppIcon-512@2x.png`);
const tile = await sharp(Buffer.from(mark.replace('<rect width="512" height="512"', '<rect width="512" height="512" rx="112"'))).resize(400, 400).png().toBuffer();
for (const n of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) {
  await sharp({ create: { width: 2732, height: 2732, channels: 3, background: '#FBFAF6' } }).composite([{ input: tile, gravity: 'center' }]).png().toFile(`${set}/Splash.imageset/${n}`);
}
console.log('iOS icon and splash written');
