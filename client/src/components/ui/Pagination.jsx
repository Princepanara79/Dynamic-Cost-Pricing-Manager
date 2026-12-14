import React from 'react';
import { useTranslation } from 'react-i18next';
import { FiChevronLeft, FiChevronRight } from 'react-icons/fi';

export default function Pagination({
  pagination,
  onPageChange,
  onLimitChange,
  pageSizeOptions = [10, 25, 50, 100],
}) {
  const { t } = useTranslation();
  if (!pagination) return null;
  const { page, limit, totalRecords, totalPages, hasNextPage, hasPreviousPage } = pagination;
  const start = totalRecords === 0 ? 0 : (page - 1) * limit + 1;
  const end = Math.min(page * limit, totalRecords);

  return (
    <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 bg-white border-t border-slate-200 text-sm text-slate-600">
      <div className="flex items-center gap-3">
        <span>
          {t('pagination.showing', 'Showing')}{' '}
          <span className="font-medium text-slate-900">{start}</span>–
          <span className="font-medium text-slate-900">{end}</span>{' '}
          {t('pagination.of', 'of')}{' '}
          <span className="font-medium text-slate-900">{totalRecords}</span>
        </span>
        {onLimitChange && (
          <label className="flex items-center gap-1.5 text-xs text-slate-500">
            <span>{t('pagination.rows', 'Rows:')}</span>
            <select
              value={limit}
              onChange={(e) => onLimitChange(Number(e.target.value))}
              className="border border-slate-300 rounded px-2 py-1 text-xs bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              aria-label="Rows per page"
            >
              {pageSizeOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onPageChange(page - 1)}
          disabled={!hasPreviousPage}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"
          aria-label="Previous page"
        >
          <FiChevronLeft className="w-4 h-4" />
          <span>{t('pagination.prev', 'Prev')}</span>
        </button>
        <span className="px-2 text-xs font-medium text-slate-700">
          {t('pagination.page', 'Page')} {page} {t('pagination.of', 'of')} {Math.max(1, totalPages)}
        </span>
        <button
          type="button"
          onClick={() => onPageChange(page + 1)}
          disabled={!hasNextPage}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"
          aria-label="Next page"
        >
          <span>{t('pagination.next', 'Next')}</span>
          <FiChevronRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
