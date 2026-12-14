(() => {
  if (window.__geVideoPublisher) return;
  const chunks = [];
  let submitted = false;
  const fire = (element, type) => element.dispatchEvent(new Event(type, { bubbles: true }));
  const fileInput = () => [...document.querySelectorAll('input[type="file"]')].find(input => {
    const accept = (input.getAttribute('accept') || '').toLowerCase();
    return accept.includes('video') || accept.includes('mp4') || accept.includes('.mov');
  });
  const titleInput = () => [...document.querySelectorAll('input')].find(input => {
    const text = `${input.placeholder || ''} ${input.getAttribute('aria-label') || ''}`;
    return text.includes('标题');
  });
  const descriptionInput = () => {
    const candidates = [...document.querySelectorAll('textarea,[contenteditable="true"]')];
    return candidates.find(element => `${element.placeholder || ''} ${element.getAttribute('aria-label') || ''}`.match(/正文|描述|简介/)) || candidates[0];
  };
  const publishButton = () => {
    const custom = document.querySelector('xhs-publish-btn');
    if (custom && custom.textContent.trim() === '发布') return custom;
    return [...document.querySelectorAll('button,[role="button"]')].find(element => element.textContent.trim() === '发布');
  };
  const setValue = (element, value) => {
    if (!element) return false;
    if (element.matches('input,textarea')) {
      const prototype = element.matches('input') ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
      if (setter) setter.call(element, value); else element.value = value;
    } else {
      element.textContent = value;
    }
    fire(element, 'input');
    fire(element, 'change');
    return true;
  };
  const inspect = () => ({
    url: location.href,
    hasFileInput: !!fileInput(),
    hasTitleInput: !!titleInput(),
    hasDescriptionInput: !!descriptionInput(),
    canPublish: !!publishButton(),
  });
  const fill = meta => ({
    titleFilled: setValue(titleInput(), meta.title),
    descriptionFilled: setValue(descriptionInput(), meta.description),
  });
  const publicationResult = () => {
    const text = document.body?.innerText || '';
    const success = /发布成功|笔记发布成功|发布完成/.test(text) || /\/publish\/(?:success|published)/.test(location.pathname);
    const verification = text.includes('扫码验证') && text.includes('小红书APP');
    return {
      state: success ? 'published' : verification ? 'verification' : titleInput() && descriptionInput() ? 'editor' : 'unknown',
      url: location.href,
      submitted,
    };
  };
  window.__geVideoPublisher = {
    inspect,
    publicationResult,
    reset() {
      chunks.length = 0;
      submitted = false;
      return inspect();
    },
    chunk(index, value) {
      if (!chunks[index]) chunks[index] = [];
      chunks[index].push(value);
      return chunks[index].length;
    },
    fill(meta) {
      const result = fill(meta);
      const complete = result.titleFilled && result.descriptionFilled;
      return { uploaded: true, ...result, message: complete ? '标题、正文和标签已填写' : '部分文案字段未找到，请在小红书页面中检查' };
    },
    finish(meta) {
      const input = fileInput();
      if (!input) return { uploaded: false, titleFilled: false, descriptionFilled: false, message: '未找到视频上传控件，请登录并进入发布视频页面' };
      try {
        const definitions = meta.files || [];
        if (definitions.length !== 1 || definitions[0].type !== 'video/mp4') {
          return { uploaded: false, titleFilled: false, descriptionFilled: false, message: '自动发布只接收一个剪映导出的完整 MP4，未上传' };
        }
        const definition = definitions[0];
        const parts = (chunks[0] || []).map(value => {
          const binary = atob(value);
          const bytes = new Uint8Array(binary.length);
          for (let offset = 0; offset < binary.length; offset++) bytes[offset] = binary.charCodeAt(offset);
          return bytes;
        });
        const file = new File([new Blob(parts, { type: definition.type })], definition.filename, { type: definition.type });
        const transfer = new DataTransfer();
        transfer.items.add(file);
        input.files = transfer.files;
        fire(input, 'input');
        fire(input, 'change');
        const uploaded = input.files.length === 1 && input.files[0].size === file.size;
        return { uploaded, titleFilled: false, descriptionFilled: false, message: uploaded ? '完整 MP4 已交给小红书，等待上传完成' : '视频交接未完成，请检查上传控件' };
      } catch (error) {
        return { uploaded: false, titleFilled: false, descriptionFilled: false, message: `网页上传交接失败：${String(error)}` };
      } finally {
        chunks.length = 0;
      }
    },
    publish() {
      if (submitted) return { clicked: false, message: '本次发布已经点击过，不会重复提交' };
      const button = publishButton();
      if (!button) return { clicked: false, message: '未找到发布按钮，未执行发布' };
      if (button.disabled || button.getAttribute('aria-disabled') === 'true') {
        return { clicked: false, message: '发布按钮当前不可用，请检查视频上传状态和必填项' };
      }
      submitted = true;
      button.click();
      return { clicked: true, message: '已点击一次发布，正在核验平台结果' };
    },
  };
})();
