(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const authShell = $('#authShell');
  const dashboard = $('#dashboard');
  const tabs = Array.from(document.querySelectorAll('.tab'));
  const indicator = $('#tabIndicator');
  const loginForm = $('#loginForm');
  const registerForm = $('#registerForm');
  const loginSubmit = $('#loginSubmit');
  const registerSubmit = $('#registerSubmit');
  const toastEl = $('#toast');

  let toastTimer = null;
  function toast(message, type = 'error') {
    clearTimeout(toastTimer);
    toastEl.textContent = message;
    toastEl.className = `toast show ${type}`;
    toastTimer = setTimeout(() => {
      toastEl.className = 'toast';
    }, 3200);
  }

  async function api(url, options = {}) {
    let res;
    try {
      res = await fetch(url, {
        ...options,
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          ...(options.headers || {}),
        },
      });
    } catch {
      throw new Error('网络连接失败，请检查服务是否运行');
    }
    let data = {};
    try {
      data = await res.json();
    } catch {
      /* 忽略非 JSON 响应 */
    }
    if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`);
    return data;
  }

  function moveIndicator() {
    const active = tabs.find((t) => t.classList.contains('active'));
    if (!active) return;
    indicator.style.width = `${active.offsetWidth}px`;
    indicator.style.transform = `translateX(${active.offsetLeft}px)`;
  }

  function setMode(mode) {
    const isLogin = mode === 'login';
    loginForm.classList.toggle('hidden', !isLogin);
    registerForm.classList.toggle('hidden', isLogin);
    tabs.forEach((tab) => {
      const active = tab.dataset.mode === mode;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    });
    requestAnimationFrame(moveIndicator);
  }

  function setLoading(button, loading) {
    button.disabled = loading;
    button.classList.toggle('loading', loading);
  }

  function showDashboard(user) {
    const name = user.displayName || user.username;
    $('#dashAvatar').textContent = name.trim().charAt(0).toUpperCase();
    $('#dashWelcome').textContent = `欢迎，${name}`;
    $('#infoUsername').textContent = user.username;
    $('#infoEmail').textContent = user.email;
    $('#infoId').textContent = `#${user.id}`;
    $('#infoCreated').textContent = String(user.createdAt || '').replace('T', ' ').slice(0, 19);
    authShell.classList.add('hidden');
    dashboard.classList.remove('hidden');
    loadChatHistory();
  }

  /* ---------- AI 聊天：登录后可见，记录存后端 MySQL ---------- */
  const chatMessagesEl = $('#chatMessages');
  const chatForm = $('#chatForm');
  const chatInput = $('#chatInput');
  const chatSendBtn = $('#chatSendBtn');
  const clearChatBtn = $('#clearChatBtn');
  let chatLoaded = false;

  function renderChatMessage(role, content) {
    if (!chatMessagesEl) return;
    const empty = chatMessagesEl.querySelector('.chat-empty');
    if (empty) empty.remove();
    const div = document.createElement('div');
    div.className = `chat-msg ${role === 'user' ? 'user' : 'assistant'}`;
    div.textContent = content; // 用 textContent 渲染，避免 AI 回复里的 HTML 被执行
    chatMessagesEl.appendChild(div);
    chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
    return div;
  }

  function showChatEmpty() {
    if (!chatMessagesEl || chatMessagesEl.children.length) return;
    const div = document.createElement('div');
    div.className = 'chat-empty';
    div.textContent = '还没有聊天记录，输入第一条消息开始吧。';
    chatMessagesEl.appendChild(div);
  }

  async function loadChatHistory() {
    if (!chatMessagesEl || chatLoaded) return;
    chatLoaded = true;
    try {
      const data = await api('/api/chat/history');
      chatMessagesEl.innerHTML = '';
      (data.messages || []).forEach((msg) => renderChatMessage(msg.role, msg.content));
      showChatEmpty();
    } catch {
      // 未配置 DeepSeek 或加载失败时也不影响登录页，只显示提示
      chatMessagesEl.innerHTML = '';
      showChatEmpty();
    }
  }

  if (chatForm) {
    chatForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = chatInput.value.trim();
      if (!text) return;
      chatInput.value = '';
      renderChatMessage('user', text);
      const typing = renderChatMessage('assistant', '正在思考…');
      if (typing) typing.classList.add('typing');
      chatSendBtn.disabled = true;
      chatInput.disabled = true;
      try {
        const data = await api('/api/chat', {
          method: 'POST',
          body: JSON.stringify({ message: text }),
        });
        if (typing) typing.remove();
        renderChatMessage('assistant', data.reply || '');
      } catch (err) {
        if (typing) typing.remove();
        toast(err.message);
        if (String(err.message).includes('未登录')) {
          dashboard.classList.add('hidden');
          authShell.classList.remove('hidden');
        }
      } finally {
        chatSendBtn.disabled = false;
        chatInput.disabled = false;
        chatInput.focus();
      }
    });
  }

  if (clearChatBtn) {
    clearChatBtn.addEventListener('click', async () => {
      try {
        await api('/api/chat/history', { method: 'DELETE' });
        if (chatMessagesEl) chatMessagesEl.innerHTML = '';
        showChatEmpty();
        toast('聊天记录已清空', 'success');
      } catch (err) {
        toast(err.message);
      }
    });
  }

  /* ---------- 事件绑定 ---------- */

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => setMode(tab.dataset.mode));
  });

  document.querySelectorAll('[data-goto]').forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.dataset.goto));
  });

  // resize 时防抖处理 tab 指示器，避免频繁重排
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(moveIndicator, 150);
  });

  document.querySelectorAll('.eye-toggle').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.target);
      if (!input) return;
      input.type = input.type === 'password' ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(input.type === 'text'));
    });
  });

  // 注册密码强度提示：长度、字母 + 数字
  const regPasswordInput = $('#regPassword');
  const regPasswordHint = $('#regPasswordHint');
  function updatePasswordHint() {
    if (!regPasswordInput || !regPasswordHint) return;
    const value = regPasswordInput.value;
    const hasLetter = /[A-Za-z]/.test(value);
    const hasDigit = /\d/.test(value);
    if (!value) {
      regPasswordHint.textContent = '密码至少 8 位，建议字母 + 数字组合';
      regPasswordHint.className = 'password-hint';
      return;
    }
    if (value.length < 8) {
      regPasswordHint.textContent = `密码长度 ${value.length} / 8 位，还差 ${8 - value.length} 位`;
      regPasswordHint.className = 'password-hint weak';
    } else if (hasLetter && hasDigit) {
      regPasswordHint.textContent = '密码强度不错：长度足够，且包含字母和数字';
      regPasswordHint.className = 'password-hint strong';
    } else {
      regPasswordHint.textContent = '密码长度够了，建议再加上字母和数字组合更安全';
      regPasswordHint.className = 'password-hint weak';
    }
  }
  if (regPasswordInput) {
    regPasswordInput.addEventListener('input', updatePasswordHint);
  }

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const account = $('#loginAccount').value.trim();
    const password = $('#loginPassword').value;
    if (!account || !password) return toast('请输入账号和密码');

    setLoading(loginSubmit, true);
    try {
      const data = await api('/api/login', {
        method: 'POST',
        body: JSON.stringify({ account, password }),
      });
      toast(data.message || '登录成功', 'success');
      $('#loginPassword').value = '';
      showDashboard(data.user);
    } catch (err) {
      toast(err.message);
    } finally {
      setLoading(loginSubmit, false);
    }
  });

  registerForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = $('#regUsername').value.trim();
    const displayName = $('#regDisplayName') ? $('#regDisplayName').value.trim() : '';
    const email = $('#regEmail').value.trim();
    const password = $('#regPassword').value;
    const confirmPassword = $('#regConfirm').value;

    if (!/^[\w\u4e00-\u9fa5]{2,30}$/.test(username)) {
      return toast('用户名需为 2-30 位字母、数字、下划线或中文');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return toast('请输入有效的邮箱地址');
    }
    if (password.length < 8) return toast('密码至少需要 8 位');
    if (password !== confirmPassword) return toast('两次输入的密码不一致');

    setLoading(registerSubmit, true);
    try {
      const data = await api('/api/register', {
        method: 'POST',
        body: JSON.stringify({
          username,
          email,
          password,
          ...(displayName ? { displayName } : {}),
        }),
      });
      toast(data.message || '注册成功', 'success');
      registerForm.reset();
      showDashboard(data.user);
    } catch (err) {
      toast(err.message);
    } finally {
      setLoading(registerSubmit, false);
    }
  });

  $('#logoutBtn').addEventListener('click', async () => {
    try {
      await api('/api/logout', { method: 'POST' });
    } catch {
      /* 即使请求失败也回到登录页 */
    }
    dashboard.classList.add('hidden');
    authShell.classList.remove('hidden');
    chatLoaded = false;
    if (chatMessagesEl) chatMessagesEl.innerHTML = '';
    $('#loginAccount').value = '';
    $('#loginPassword').value = '';
    setMode('login');
    toast('已退出登录', 'success');
  });

  /* 刷新后自动恢复登录态 */
  (async () => {
    setMode('login');
    try {
      const data = await api('/api/me');
      showDashboard(data.user);
    } catch {
      /* 未登录，保持登录页 */
    }
  })();
})();
