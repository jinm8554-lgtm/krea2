export async function readReferenceImage(url, label) {
  let bitmap;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error();
    bitmap = await createImageBitmap(await response.blob());
    const scale = Math.min(1, 960 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const drawing = canvas.getContext('2d', { alpha: false });
    drawing.fillStyle = '#fff';
    drawing.fillRect(0, 0, canvas.width, canvas.height);
    drawing.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.8);
  } catch {
    throw new Error(`无法读取参考图「${label}」，请重新选择后再润色。`);
  } finally {
    bitmap?.close();
  }
}
