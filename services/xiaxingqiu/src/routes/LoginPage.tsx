import { useCallback, useEffect, useRef, useState } from 'react';
import { createQrSession, loginByPhone, loginByToken, pollQrSession, sendSms, type QrSession } from '../api/client';
import { useAuth } from '../hooks/useAuth';
import { QRCodeSVG } from 'qrcode.react';

/** 与 App 端 PHONE_REGION_DEFAULT 一致：上游要求带正号。 */
const CC_DEFAULT = '+86';

/** 把输入归一化成 "+86" 形式：只保留数字再补正号。 */
function normalizeCc(v: string): string {
  const digits = v.replace(/[^\d]/g, '');
  return digits ? '+' + digits : '';
}

type LoginMode = 'sms' | 'qr';

/**
 * 轮询循环用 setTimeout 链而不是 setInterval：每次间隔按服务端返回的 poll_after_ms 走，
 * 且请求本身可能比间隔还慢，链式调度不会堆积并发轮询。
 */
function QrLoginPanel({ onLoggedIn }: { onLoggedIn: () => Promise<void> }) {
  const [session, setSession] = useState<QrSession | null>(null);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'expired' | 'logged' | 'error' | 'no-token'>('loading');
  const [scanHint, setScanHint] = useState('等待扫码');
  const [error, setError] = useState('');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aliveRef = useRef(true);
  // 连续自动换码的次数：任何一次成功的 pending 轮询都会清零。
  // 封顶后转「手动重新生成」，避免失效循环把建会话接口打爆（上游频控会回
  // 10405 这类统一文案「验证码发送过于频繁」）。
  const autoRefreshRef = useRef(0);

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const create = useCallback(async () => {
    stopTimer();
    setPhase('loading');
    setError('');
    setScanHint('正在生成二维码…');
    try {
      const s = await createQrSession();
      if (!aliveRef.current) return;
      setSession(s);
      setPhase('ready');
      setScanHint('请用虾星球 App（1.0.9 及以上）扫码');
      const tick = async () => {
        if (!aliveRef.current) return;
        try {
          const result = await pollQrSession(s.session_id);
          if (!aliveRef.current) return;
          if (result.kind === 'pending') {
            autoRefreshRef.current = 0; // 会话活着，连续换码计数清零
            setScanHint(result.status === 'scanned' ? '已扫码，请在手机上确认' : '等待扫码');
            timerRef.current = setTimeout(() => { void tick(); }, s.poll_after_ms);
          } else if (result.kind === 'logged-in') {
            setPhase('logged');
            setScanHint('已确认登录，正在进入…');
            await onLoggedIn();
          } else if (result.kind === 'expired') {
            // 上游会话实测约 2 分钟即失效（不是早期注释写的 10 分钟）：过期自动换一张，
            // 不打断用户；连续换码封顶 3 次并逐次退避，防止失效循环无限打建会话接口。
            if (autoRefreshRef.current >= 3) {
              setPhase('error');
              setScanHint('二维码已失效');
              setError('二维码刷新次数过多，请点击下方按钮重新生成');
              return;
            }
            autoRefreshRef.current += 1;
            setPhase('expired');
            setScanHint('二维码已失效，正在刷新…');
            timerRef.current = setTimeout(() => { void create(); }, 1200 * autoRefreshRef.current);
          } else if (result.kind === 'no-token') {
            // 确认成功但响应里没带 token：只提示不展示原始响应（响应可能带上游凭证中转信息）
            setPhase('no-token');
            setScanHint('App 已确认，但登录响应缺少 token，请重新生成二维码');
          } else {
            // 网络抖动等瞬时错误不终止轮询；真正的业务错误（4xx/鉴权）停止并展示
            if (result.code === -1 && /HTTP|轮询/.test(result.message)) {
              timerRef.current = setTimeout(() => { void tick(); }, s.poll_after_ms);
              return;
            }
            setPhase('error');
            setError(result.message);
          }
        } catch (e) {
          if (!aliveRef.current) return;
          // 轮询请求抛错多半是网络抖动，继续下一轮
          timerRef.current = setTimeout(() => { void tick(); }, s.poll_after_ms);
          setError((e as Error).message);
        }
      };
      timerRef.current = setTimeout(() => { void tick(); }, s.poll_after_ms);
    } catch (e) {
      if (!aliveRef.current) return;
      setPhase('error');
      setError((e as Error).message);
    }
  }, [onLoggedIn, stopTimer]);

  // 手动重建：清掉自动换码计数，重新给满 3 次自动换码机会
  const manualCreate = useCallback(() => {
    autoRefreshRef.current = 0;
    void create();
  }, [create]);

  useEffect(() => {
    aliveRef.current = true;
    void create();
    return () => {
      aliveRef.current = false;
      stopTimer();
    };
  }, [create, stopTimer]);

  return (
    <div className="qr-login">
      <div className="qr-login-frame" data-phase={phase}>
        {session && (phase === 'ready' || phase === 'expired') ? (
          <>
            <QRCodeSVG value={session.qr_payload} size={188} marginSize={2} />
            {phase === 'expired' ? <div className="qr-login-mask">二维码已失效，正在刷新…</div> : null}
          </>
        ) : phase === 'logged' ? (
          <div className="qr-login-state ok">✓ 已确认登录</div>
        ) : phase === 'error' || phase === 'no-token' ? (
          <div className="qr-login-state bad">扫码登录中断</div>
        ) : (
          <div className="qr-login-state">生成二维码中…</div>
        )}
      </div>
      <p className="qr-login-hint">{scanHint}</p>
      {/* 防钓鱼提示：QR 登录的固有风险是"替别人扫了攻击者的码"，提醒确认是本人操作 */}
      <p className="qr-login-safe-hint">请确认是你本人发起的登录；不要扫描他人发来的二维码，谨防账号被他人登录。</p>
      {error ? <p className="qr-login-error">{error}</p> : null}
      {phase === 'error' ? <button className="text-btn" onClick={manualCreate}>重新生成二维码</button> : null}
      {phase === 'no-token' ? (
        // 联调原始响应面板已移除：响应里可能带上游 Set-Cookie 中转信息，不进 DOM
        <button className="text-btn" onClick={manualCreate}>重新生成二维码</button>
      ) : null}
    </div>
  );
}

export function LoginPage() {
  const { refresh } = useAuth();
  const [mode, setMode] = useState<LoginMode>('sms');
  const [cc, setCc] = useState(CC_DEFAULT);
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [token, setToken] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  const onSend = async () => {
    if (!phone) return setMsg('请输入手机号');
    setBusy(true);
    setMsg('');
    try {
      await sendSms(cc, phone);
      setMsg('验证码已发送');
      setCooldown(60);
      const t = setInterval(() => {
        setCooldown((v) => {
          if (v <= 1) {
            clearInterval(t);
            return 0;
          }
          return v - 1;
        });
      }, 1000);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const onLogin = async () => {
    if (!phone || !code) return setMsg('请输入手机号和验证码');
    setBusy(true);
    setMsg('');
    try {
      await loginByPhone(cc, phone, code);
      await refresh();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const onTokenLogin = async () => {
    if (!token.trim()) return setMsg('请粘贴 access_token');
    setBusy(true);
    setMsg('');
    try {
      await loginByToken(token.trim());
      await refresh();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
      <div className="login-card">
        <h1>虾星球</h1>
        <p className="hint">网页版登录</p>

        <div className="login-tabs">
          <button className={`login-tab${mode === 'sms' ? ' active' : ''}`} onClick={() => setMode('sms')}>验证码登录</button>
          <button className={`login-tab${mode === 'qr' ? ' active' : ''}`} onClick={() => setMode('qr')}>扫码登录</button>
        </div>

        {mode === 'sms' ? (
          <>
            <div className="row">
              <input id="cc" value={cc} onChange={(e) => setCc(normalizeCc(e.target.value))} placeholder="+86" inputMode="numeric" />
              <input id="phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="手机号" inputMode="tel" />
            </div>
            <div className="row">
              <input id="code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="验证码" inputMode="numeric" />
              <button onClick={onSend} disabled={busy || cooldown > 0}>
                {cooldown > 0 ? `${cooldown}s` : '获取验证码'}
              </button>
            </div>
            <button className="primary" onClick={onLogin} disabled={busy}>
              登录
            </button>

            <details className="advanced">
              <summary>高级 / 手动粘贴 token</summary>
              <textarea value={token} onChange={(e) => setToken(e.target.value)} placeholder="若短信登录不可用，可粘贴 access_token" />
              <button onClick={onTokenLogin} disabled={busy}>
                用 token 登录
              </button>
            </details>

            <p className="msg">{msg}</p>
          </>
        ) : (
          <QrLoginPanel onLoggedIn={refresh} />
        )}

        {/* 对齐上游 qr-sessions 的同意声明（privacy_policy_version/terms_version）：登录即视为同意 */}
        <p className="login-consent">登录即表示同意《虾星球用户协议》与《隐私政策》，登录行为仅在你本人操作时有效。</p>
      </div>
    </div>
  );
}
