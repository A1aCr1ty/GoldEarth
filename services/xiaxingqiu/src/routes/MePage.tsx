import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { decryptToken, fetchTokens, logout, type TokenPair } from '../api/client';
import { fmtNum, pick } from '../api/normalize';
import { useWalletBalance } from '../api/queries/energy';
import { ProfileBody } from '../components/profile/ProfileBody';
import { EditProfileSheet } from '../components/profile/EditProfileSheet';
import { Button } from '../components/ui/Button';
import { ErrorBox, Spinner } from '../components/ui/Feedback';
import { Icon } from '../components/ui/Icon';
import { Modal } from '../components/ui/Modal';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';

/**
 * 我的页 = 自己的用户主页 + 右上角入口 + 钱包概览。
 * 与别人的主页共用 ProfileBody，保证观感完全一致——只多了右上角的 Token/退出、
 * 能量曲线卡片和钱包概览（对齐 App 的 MyProfileScreen）。
 * 用户 id 取自会话（/auth/status 的 user.id），与 App 的 useAuthSession().userId 一致。
 */
export function MePage() {
  const { ready, meId } = useAuth();
  const navigate = useNavigate();
  const [tokenOpen, setTokenOpen] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);

  if (!ready || !meId) {
    return (
      <div className="content-col profile-page me-page">
        <header className="topbar profile-topbar">
          <span className="title">我的</span>
        </header>
        {ready ? <ErrorBox message="未取到当前账号信息，请退出后重新登录（或重新粘贴 token）" /> : <Spinner />}
      </div>
    );
  }

  return (
    <div className="content-col profile-page me-page">
      <ProfileBody
        userId={meId}
        self
        title="我的"
        onEdit={() => setEditOpen(true)}
        topbarRight={
          <div className="topbar-actions">
            <button
              className="icon-btn"
              title="搜索我的帖子和回复"
              aria-label="搜索我的帖子和回复"
              onClick={() => navigate(`/u/${encodeURIComponent(meId)}/search`)}
            >
              <Icon name="search" size={19} />
            </button>
            <button className="icon-btn" title="Token" onClick={() => setTokenOpen(true)}>
              <Icon name="key" size={19} />
            </button>
            <button
              className="icon-btn"
              title="退出登录"
              onClick={() => setLogoutOpen(true)}
            >
              <Icon name="logout" size={19} />
            </button>
          </div>
        }
        footer={<WalletSummary />}
      />
      <TokenSheet open={tokenOpen} onClose={() => setTokenOpen(false)} />
      <EditProfileSheet open={editOpen} onClose={() => setEditOpen(false)} userId={meId} />
      <Modal open={logoutOpen} onClose={() => setLogoutOpen(false)} className="logout-modal" ariaLabelledBy="logout-dialog-title">
        <div className="logout-confirm">
          <div className="logout-icon"><Icon name="logout" size={21} /></div>
          <h3 id="logout-dialog-title">确认退出登录？</h3>
          <p>退出后需要重新登录或重新粘贴 token 才能继续使用。</p>
          <div className="logout-actions">
            <Button variant="text" onClick={() => setLogoutOpen(false)}>取消</Button>
            <Button
              variant="primary"
              onClick={async () => {
                await logout();
                location.reload();
              }}
            >
              退出登录
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

/** 钱包概览：余额 / 累计获得 / 累计消耗（App 的 MyProfileScreen 顶部三块）。 */
function WalletSummary() {
  const navigate = useNavigate();
  const q = useWalletBalance();
  if (q.isLoading || q.isError || !q.data) return null;
  const balance = pick<number>(q.data, ['balance_e', 'balanceE', 'balance']);
  const earned = pick<number>(q.data, ['total_earned_e', 'totalEarnedE', 'total_earned']);
  const spent = pick<number>(q.data, ['total_spent_e', 'totalSpentE', 'total_spent']);
  if (balance === undefined && earned === undefined && spent === undefined) return null;
  return (
    <section className="wallet-card" aria-label="能量钱包概览">
      <div className="wallet-card-head">
        <div>
          <div className="wallet-title">能量钱包</div>
          <div className="wallet-subtitle">账户能量概览</div>
        </div>
        <button className="wallet-detail-btn" onClick={() => navigate('/energy/transactions')}>
          <Icon name="history" size={16} />
          <span>明细</span>
          <Icon name="chevronRight" size={14} />
        </button>
      </div>
      <div className="wallet-row">
        <div className="wallet-cell wallet-cell-primary">
          <div className="wallet-num">{fmtNum(balance) || 0}</div>
          <div className="wallet-label">余额</div>
        </div>
        <div className="wallet-cell">
          <div className="wallet-num">{fmtNum(earned) || 0}</div>
          <div className="wallet-label">累计获得</div>
        </div>
        <div className="wallet-cell">
          <div className="wallet-num">{fmtNum(spent) || 0}</div>
          <div className="wallet-label">累计消耗</div>
        </div>
      </div>
    </section>
  );
}

/** Token 面板：界面不显示 token 明文，点复制才解密并写剪贴板。 */
export function TokenSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { meId } = useAuth();
  const toast = useToast();
  const [pair, setPair] = useState<TokenPair | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) {
      setPair(null); // 关闭即丢弃内存中的完整 token
      setCopied(false);
      return;
    }
    setLoading(true);
    fetchTokens()
      .then(setPair)
      .catch(() => setPair({ ok: false, msg: '获取失败' }))
      .finally(() => setLoading(false));
  }, [open]);

  if (!open) return null;

  const copy = async () => {
    if (!pair?.token || !pair?.nonce || !meId) return;
    try {
      const plaintext = await decryptToken(pair.token, meId, pair.nonce);
      await navigator.clipboard.writeText(plaintext);
    } catch {
      // 剪贴板 API 不可用（非 HTTPS）时降级：先解密再用隐藏输入框复制
      try {
        const plaintext = await decryptToken(pair.token!, meId, pair.nonce!);
        const ta = document.createElement('textarea');
        ta.value = plaintext;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, plaintext.length);
        try { document.execCommand('copy'); } catch { /* 忽略 */ }
        ta.remove();
      } catch {
        toast('解密失败');
        return;
      }
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Modal open onClose={onClose} className="token-modal" ariaLabel="Token">
      <div className="sheet">
        <header className="sheet-head">
          <button className="link" onClick={onClose}>
            关闭
          </button>
          <span className="title">Token</span>
        </header>

        <div className="token-warn">
          ⚠️ 请勿泄露你的 token。任何人拿到 token 都能以你的身份操作账号（发帖、评论、关注、消耗能量等），且无法撤销——一旦泄露只能重新登录作废旧
          token。页面只展示脱敏内容，点「复制」才会解密并复制完整 token。
        </div>

        {pair?.disabled ? (
          <p className="msg">管理员未开启 token 导出功能。如需把 token 复制给外部工具，需在服务端设置 <code>ALLOW_TOKEN_EXPORT=true</code> 后重启。</p>
        ) : (
          <>
            <p className="msg" style={{ textAlign: 'left', margin: '8px 0 4px' }}>
              access_token
            </p>
            <div className="token-row">
              <textarea className="c-input" readOnly rows={3} value={loading ? '加载中…' : (pair?.token ? '已加密（点复制获取明文）' : pair?.msg || '获取中…')} />
              <button className="copy" onClick={() => void copy()}>
                {copied ? '✓' : '复制'}
              </button>
            </div>
          </>
        )}

        {pair && !pair.ok && !pair.disabled ? <p className="msg">{pair.msg || '获取失败'}</p> : null}
      </div>
    </Modal>
  );
}
