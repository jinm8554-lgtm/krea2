(() => {
  const extensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/avif': 'avif' };
  const imageType = type => Object.hasOwn(extensions, type);

  function namedImage(blob, index = 0) {
    if (blob instanceof File && /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(blob.name)) return blob;
    return new File([blob], `clipboard-${Date.now()}-${index + 1}.${extensions[blob.type] || 'png'}`, { type: blob.type });
  }

  function filesFrom(data) {
    if (!data) return [];
    const files = Array.from(data.files || []).filter(file => imageType(file.type));
    if (files.length) return files.map(namedImage);
    return Array.from(data.items || []).filter(item => item.kind === 'file' && imageType(item.type))
      .map(item => item.getAsFile()).filter(Boolean).map(namedImage);
  }

  async function read() {
    // Clipboard buttons share the same image-first behavior as Ctrl+V.
    if (navigator.clipboard?.read) {
      const items = await navigator.clipboard.read();
      const images = [];
      let text = '';
      for (const item of items) {
        const type = item.types.find(imageType);
        if (type) images.push(namedImage(await item.getType(type), images.length));
        else if (item.types.includes('text/plain')) text += await (await item.getType('text/plain')).text();
      }
      return { images, text };
    }
    return { images: [], text: await navigator.clipboard.readText() };
  }

  function assign(input, files) {
    if (!input || input.disabled || !files.length) return false;
    const transfer = new DataTransfer();
    (input.multiple ? files : files.slice(0, 1)).forEach(file => transfer.items.add(file));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  function listen(handler) {
    document.addEventListener('paste', event => {
      if (event.defaultPrevented) return;
      const target = event.target;
      if (target instanceof Element && target.closest('.site-header, .settings-panel, [data-model-settings]')) return;
      const files = filesFrom(event.clipboardData);
      if (!files.length) return;
      // Returning false lets other handlers or the browser process the event.
      if (handler(files, event) !== false) event.preventDefault();
    });
  }

  async function pngFrom(blobOrUrl) {
    if (!blobOrUrl) throw new Error('没有可复制的图片');
    const blob = blobOrUrl instanceof Blob ? blobOrUrl : await fetch(blobOrUrl).then(response => {
      if (!response.ok) throw new Error('无法读取图片');
      return response.blob();
    });
    let png = blob;
    if (blob.type !== 'image/png') {
      const bitmap = await createImageBitmap(blob);
      try {
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        canvas.getContext('2d').drawImage(bitmap, 0, 0);
        png = await new Promise((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(new Error('图片转换失败')), 'image/png'));
      } finally { bitmap.close(); }
    }
    return png;
  }

  function copy(blobOrUrl) {
    return navigator.clipboard.write([new ClipboardItem({ 'image/png': pngFrom(blobOrUrl) })]);
  }

  function copyButton(source, className = '') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className || 'copy-image';
    button.textContent = '复制图片';
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await copy(typeof source === 'function' ? source() : source);
        button.textContent = '已复制';
      } catch {
        button.textContent = '复制失败';
      } finally {
        setTimeout(() => { button.textContent = '复制图片'; button.disabled = false; }, 1500);
      }
    });
    return button;
  }

  window.ImageClipboard = { filesFrom, read, assign, listen, copy, copyButton };
})();
