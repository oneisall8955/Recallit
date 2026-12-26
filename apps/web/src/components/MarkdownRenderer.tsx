import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface MarkdownRendererProps {
  content: string;
  className?: string;
}

function sanitizeModelMarkup(text: string): string {
  if (!text) return '';
  return text
    .replace(/<\s*[｜|]\s*DSML\s*[｜|][\s\S]*?(?:<\/\s*[｜|]\s*DSML\s*[｜|][^>]*>|\/?\s*>)/gi, '')
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function MarkdownRenderer({ content, className = '' }: MarkdownRendererProps) {
  const cleaned = sanitizeModelMarkup(content);

  return (
    <div className={`recall-prose ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children, ...props }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              {...props}
            >
              {children}
            </a>
          ),
        }}
      >
        {cleaned}
      </ReactMarkdown>
    </div>
  );
}
