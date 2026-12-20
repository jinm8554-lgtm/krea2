(() => {
  const header = document.querySelector('[data-current-page]');
  if (!header) return;

  const pages = [
    ['h3-video', 'h3-video-workbench/', 'H3 视频工作台（ReelBox）'],
    ['h3-runninghub', 'h3-runninghub/', 'H3 视频工作台（RunningHub）'],
    ['replace', 'h3-character-replacement.html', 'H3 人物替换'],
    ['remove', 'minimax-remover.html', 'H3 一键消除'],
    ['studio', 'krea2.html', 'Krea 2'],
    ['anime', 'anima.html', '二次元生成'],
    ['upscale', 'image-upscaler.html', '图片高清化'],
    ['crop', 'image-cropper.html', '图片裁剪'],
    ['instruction-inbox', 'instruction-inbox.html', '指令收集箱'],
    ['resources', 'resources.html', '资源管理'],
  ];
  const currentPage = header.dataset.currentPage;
  const isWorkbench = currentPage === 'h3-video' || currentPage === 'h3-runninghub';
  const standalone = currentPage === 'h3-video' && !location.pathname.startsWith('/h3-video-workbench/');
  const base = isWorkbench && !standalone ? '../' : './';
  const visiblePages = standalone ? pages.filter(([id]) => id === currentPage) : pages;

  const brand = document.createElement('a');
  brand.className = 'site-brand';
  brand.href = isWorkbench && !standalone ? '../' : './';
  brand.innerHTML = '<span class="site-brand-mark" aria-hidden="true">八</span><span>八草AI创作工具箱</span>';
  header.querySelector('.site-header-top').prepend(brand);

  const navigation = document.createElement('nav');
  navigation.className = 'site-nav';
  navigation.setAttribute('aria-label', '工具导航');
  for (const [id, path, label] of visiblePages) {
    const link = document.createElement('a');
    link.href = standalone ? './' : base + path;
    link.textContent = label;
    if (id === currentPage) link.setAttribute('aria-current', 'page');
    navigation.append(link);
  }
  header.querySelector('.site-header-inner').append(navigation);
})();
