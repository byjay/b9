import React from 'react';
import { parseInlineTokens, parseMarkdownBlocks } from '../core/markdownBlocks';

function renderInlineMarkdown(text: string): React.ReactNode {
  return parseInlineTokens(text).map((tok, i) => {
    if (tok.type === 'bold') {
      return (
        <strong key={i} className="font-semibold text-slate-900 dark:text-white">
          {tok.text}
        </strong>
      );
    }
    if (tok.type === 'code') {
      return (
        <code
          key={i}
          className="rounded bg-slate-200/80 px-1 py-0.5 font-mono text-[12px] text-slate-900 dark:bg-slate-800 dark:text-slate-100"
        >
          {tok.text}
        </code>
      );
    }
    return <React.Fragment key={i}>{tok.text}</React.Fragment>;
  });
}

interface SafeMarkdownViewProps {
  content: string;
  compact?: boolean;
  className?: string;
  testId?: string;
  baseHeadingLevel?: 2 | 3 | 4 | 5;
  tabIndex?: number;
}

/**
 * dangerouslySetInnerHTML 없이 Markdown 블록(제목·인용·목록·표·코드블록·인라인 강조)을 안전하게 렌더링한다.
 */
export const SafeMarkdownView: React.FC<SafeMarkdownViewProps> = ({
  content,
  compact = false,
  className = '',
  testId,
  baseHeadingLevel = 3,
  tabIndex,
}) => {
  const baseTextClass = compact ? 'text-xs leading-relaxed' : 'text-sm leading-relaxed';
  const blocks = parseMarkdownBlocks(content);
  const headingLevels = blocks
    .filter((b): b is Extract<typeof b, { type: 'heading' }> => b.type === 'heading')
    .map((b) => b.level);
  const minHeadingLevel = headingLevels.length > 0 ? Math.min(...headingLevels) : 1;

  return (
    <div
      data-testid={testId}
      tabIndex={tabIndex}
      className={`space-y-2.5 rounded-md bg-slate-50 p-4 text-slate-800 dark:bg-slate-950 dark:text-slate-200 ${baseTextClass} ${className}`}
    >
      {blocks.map((block, idx) => {
        if (block.type === 'hr') {
          return <hr key={idx} className="my-2 border-slate-200 dark:border-slate-800" />;
        }
        if (block.type === 'heading') {
          const relativeOffset = Math.max(0, block.level - minHeadingLevel);
          const resolvedLevel = Math.min(6, baseHeadingLevel + relativeOffset);
          const headingClass =
            relativeOffset === 0
              ? `${compact ? 'text-sm' : 'text-base'} font-bold text-slate-900 dark:text-white`
              : relativeOffset === 1
                ? `pt-2 ${compact ? 'text-xs' : 'text-sm'} font-bold text-slate-900 dark:text-slate-100`
                : `pt-1 ${compact ? 'text-xs' : 'text-sm'} font-semibold text-slate-900 dark:text-slate-100`;
          const children = renderInlineMarkdown(block.text);
          if (resolvedLevel === 2) return <h2 key={idx} className={headingClass}>{children}</h2>;
          if (resolvedLevel === 3) return <h3 key={idx} className={headingClass}>{children}</h3>;
          if (resolvedLevel === 4) return <h4 key={idx} className={headingClass}>{children}</h4>;
          if (resolvedLevel === 5) return <h5 key={idx} className={headingClass}>{children}</h5>;
          return <h6 key={idx} className={headingClass}>{children}</h6>;
        }
        if (block.type === 'blockquote') {
          return (
            <blockquote
              key={idx}
              className="space-y-1 rounded border-l-2 border-slate-300 bg-slate-100 px-3 py-1.5 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400"
            >
              {block.lines.map((ql, qIdx) => (
                <p key={qIdx}>{renderInlineMarkdown(ql)}</p>
              ))}
            </blockquote>
          );
        }
        if (block.type === 'code') {
          return (
            <div
              key={idx}
              tabIndex={0}
              className="overflow-x-auto rounded-md border border-slate-200 bg-slate-900 text-slate-100 dark:border-slate-800"
            >
              {block.language && (
                <div className="border-b border-slate-800 px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-slate-300">
                  {block.language}
                </div>
              )}
              <pre className="p-3 font-mono text-xs leading-relaxed">
                <code>{block.code}</code>
              </pre>
            </div>
          );
        }
        if (block.type === 'table') {
          return (
            <div
              key={idx}
              tabIndex={0}
              className="overflow-x-auto rounded-md border border-slate-200 dark:border-slate-800"
            >
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200">
                    {block.headers.map((header, hIdx) => (
                      <th key={hIdx} className="px-3 py-2 font-semibold">
                        {renderInlineMarkdown(header)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white dark:divide-slate-800 dark:bg-slate-950">
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {row.map((cell, cIdx) => (
                        <td
                          key={cIdx}
                          className="px-3 py-2 align-top text-slate-700 dark:text-slate-300"
                        >
                          {renderInlineMarkdown(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (block.type === 'list') {
          if (block.ordered) {
            return (
              <ol key={idx} className={`list-decimal space-y-1 pl-5 ${compact ? 'text-xs' : 'text-sm'}`}>
                {block.items.map((item, itemIdx) => (
                  <li key={itemIdx}>{renderInlineMarkdown(item)}</li>
                ))}
              </ol>
            );
          }
          return (
            <ul key={idx} className={`space-y-1 pl-1 ${compact ? 'text-xs' : 'text-sm'}`}>
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx} className="flex gap-2">
                  <span className="text-slate-400" aria-hidden="true">•</span>
                  <span>{renderInlineMarkdown(item)}</span>
                </li>
              ))}
            </ul>
          );
        }
        return <p key={idx}>{renderInlineMarkdown(block.text)}</p>;
      })}
    </div>
  );
};
