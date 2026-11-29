import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAiShare } from '../api/queries/aiShare';
import { AgentMarkdown } from '../components/ai/AgentMarkdown';
import { saveShareLongImage } from '../components/ai/shareImage';
import { Avatar } from '../components/ui/Avatar';
import { Empty, ErrorBox, Spinner } from '../components/ui/Feedback';
import { Icon } from '../components/ui/Icon';
import { useToast } from '../hooks/useToast';
import { copyText } from '../lib/copyText';

/**
 * AI 对话分享详情页（App 的 AIShareDetailScreen）：
 * 分享卡片（品牌行 + 消息区 + 「回答由AI生成，内容仅供参考。」声明），
 * 底部「基于此继续问」跳回对应会话继续追问。
 */
export function AiSharePage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const share = useAiShare(id);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);

  const data = share.data;

  const copyLink = async () => {
    if (await copyText(window.location.href)) {
      setCopied(true);
      toast('分享链接已复制');
      setTimeout(() => setCopied(false), 2000);
    } else {
      toast('复制失败，请手动复制地址栏链接');
    }
  };

  /** App 的「分享长图」：把整张分享卡渲染成长图 PNG，支持系统分享，否则下载。 */
  const shareLongImage = () => {
    if (!data) return;
    setSaving(true);
    void saveShareLongImage(data.title, data.messages.map((m) => ({ role: m.role, content: m.content })))
      .then((mode) => toast(mode === 'shared' ? '已分享长图' : '长图已保存'))
      .catch((e) => {
        if ((e as Error).name !== 'AbortError') toast('长图生成失败：' + (e as Error).message);
      })
      .finally(() => setSaving(false));
  };

  return (
    <div className="content-col ai-share-page">
      <header className="topbar">
        <button className="back" onClick={() => navigate(-1)} aria-label="返回">
          <Icon name="back" size={20} />
        </button>
        <span className="title">AI 对话分享</span>
        <div className="ai-share-nav-actions">
          {data ? (
            <button className="ai-share-copy" onClick={shareLongImage} disabled={saving} aria-label="分享长图" title="分享长图">
              <Icon name="image" size={17} />
              <span>{saving ? '生成中…' : '分享长图'}</span>
            </button>
          ) : null}
          <button className="ai-share-copy" onClick={() => void copyLink()} aria-label="复制分享链接" title="复制分享链接">
            <Icon name={copied ? 'star' : 'repost'} size={17} />
            <span>{copied ? '已复制' : '复制链接'}</span>
          </button>
        </div>
      </header>

      {share.isLoading ? <Spinner text="正在加载分享内容…" /> : null}
      {share.isError ? (
        <ErrorBox message="分享内容加载失败" error={share.error} onRetry={() => void share.refetch()} />
      ) : null}
      {!share.isLoading && !share.isError && !data ? <Empty text="分享内容为空或已失效" /> : null}

      {data ? (
        <article className="ai-share-card card">
          {/* 品牌行（App shareCard.brandRow） */}
          <div className="ai-share-brand">
            <span className="ai-share-logo"><Icon name="sparkles" size={16} /></span>
            <strong>虾星球</strong>
            <span className="ai-share-title">{data.title}</span>
          </div>

          <div className="ai-share-messages">
            {data.messages.length ? data.messages.map((m, i) => (
              <div key={i} className={`ai-share-msg ${m.role === 'user' ? 'user' : 'assistant'}`}>
                <div className="ai-share-msg-head">
                  <Avatar name={m.role === 'user' ? 'TA' : 'AI'} size={22} />
                  <span>{m.role === 'user' ? '提问' : '虾星球AI'}</span>
                </div>
                {m.role === 'user' ? (
                  <p className="ai-share-msg-text">{m.content}</p>
                ) : (
                  <AgentMarkdown text={m.content} />
                )}
              </div>
            )) : (
              <p className="ai-share-msg-text">{data.summary || data.title}</p>
            )}
          </div>

          {/* 免责声明（App disclaimerText 原文） */}
          <div className="ai-share-disclaimer">回答由AI生成，内容仅供参考。</div>

          <div className="ai-share-actions">
            {data.postId ? (
              <button className="text-btn" onClick={() => navigate(`/p/${encodeURIComponent(data.postId)}`)}>
                <Icon name="comment" size={15} /> 查看原帖
              </button>
            ) : null}
            <button className="text-btn" onClick={() => void copyLink()}>
              <Icon name="repost" size={15} /> 分享给好友
            </button>
          </div>
        </article>
      ) : null}
    </div>
  );
}
