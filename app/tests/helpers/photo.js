export async function fixturePhoto(page) {
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 48;
    const ctx = canvas.getContext('2d');
    const gradient = ctx.createLinearGradient(0,0,64,48); gradient.addColorStop(0,'#184d85'); gradient.addColorStop(1,'#ecc989');
    ctx.fillStyle = gradient; ctx.fillRect(0,0,64,48);
    return canvas.toDataURL().split(',')[1];
  });
  return {name:'sample.png', mimeType:'image/png', buffer:Buffer.from(data,'base64')};
}
