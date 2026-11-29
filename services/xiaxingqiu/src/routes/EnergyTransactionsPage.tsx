import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { fmtNum, fmtTime } from '../api/normalize';
import { useWalletTransactions, type WalletTransactionDirection } from '../api/queries/energy';
import { Icon } from '../components/ui/Icon';
import { Empty, ErrorBox, Spinner } from '../components/ui/Feedback';
import { useInfiniteScroll } from '../hooks/useInfiniteScroll';

function amountLabel(amount: number): string {
  return fmtNum(amount) || '0';
}

const FILTERS: { key: WalletTransactionDirection | ''; label: string }[] = [
  { key: '', label: '全部' },
  { key: 'income', label: '收入' },
  { key: 'expense', label: '支出' },
];

export function EnergyTransactionsPage() {
  const navigate = useNavigate();
  const sentinel = useRef<HTMLDivElement>(null);
  const [direction, setDirection] = useState<WalletTransactionDirection | ''>('');
  const query = useWalletTransactions(direction);
  const items = query.data ?? [];

  useInfiniteScroll(sentinel, () => {
    if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
  });

  return (
    <div className="content-col energy-transactions-page">
      <header className="topbar">
        <button className="back" onClick={() => navigate(-1)} aria-label="返回">
          <Icon name="back" size={20} />
        </button>
        <span className="title">能量明细</span>
      </header>

      <div className="energy-filter-tabs" role="tablist" aria-label="能量明细筛选">
        {FILTERS.map((filter) => (
          <button
            key={filter.key || 'all'}
            className={`energy-filter-tab${filter.key === direction ? ' active' : ''}`}
            role="tab"
            aria-selected={filter.key === direction}
            onClick={() => setDirection(filter.key)}
          >
            {filter.label}
          </button>
        ))}
      </div>

      <div className="energy-transactions-list">
        {query.isLoading ? <Spinner /> : null}
        {query.isError ? <ErrorBox message={(query.error as Error).message} error={query.error} onRetry={() => void query.refetch()} /> : null}
        {!query.isLoading && !query.isError && !items.length ? <Empty text="暂无能量变动记录" /> : null}
        {items.map((item) => (
            <article className="energy-transaction-item" key={item.id}>
            <div className="energy-transaction-main">
              <strong>{item.title}</strong>
              <span>{item.description || '能量钱包变动'}</span>
              <time>{fmtTime(item.createdAt) || '时间未知'}</time>
            </div>
            <div className="energy-transaction-side">
              <strong className={`energy-transaction-amount ${item.direction}`}>
                {item.direction === 'income' ? '+' : item.direction === 'expense' ? '-' : ''}{amountLabel(item.amount)}<small> E</small>
              </strong>
              {item.balance !== null ? <span>余额 {fmtNum(item.balance)} E</span> : null}
            </div>
          </article>
        ))}
        <div ref={sentinel} className="sentinel" />
        {query.isFetchingNextPage ? <Spinner text="加载更多…" /> : null}
        {!query.hasNextPage && items.length > 0 ? <div className="empty energy-transactions-end">没有更多了</div> : null}
      </div>
    </div>
  );
}
