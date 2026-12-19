import { Fragment, type ReactNode } from "react";

import type { InlineNode, PortableContent } from "@paperforge/shared";

export function QuizInlineContent({ nodes }: { nodes: readonly InlineNode[] }) {
  return (
    <>
      {nodes.map((node, index) => {
        if (node.type === "inlineMath") {
          return <code key={index}>[LaTeX: {node.latex}]</code>;
        }

        let content: ReactNode = node.text;

        if (node.marks?.includes("bold")) {
          content = <strong>{content}</strong>;
        }

        if (node.marks?.includes("italic")) {
          content = <em>{content}</em>;
        }

        return <Fragment key={index}>{content}</Fragment>;
      })}
    </>
  );
}

export function QuizContentView({ content }: { content: PortableContent }) {
  return (
    <div className="space-y-1 wrap-break-word whitespace-pre-wrap">
      {content.blocks.map((block, index) => {
        if (block.type === "paragraph") {
          return (
            <p key={index}>
              <QuizInlineContent nodes={block.inlines} />
            </p>
          );
        }

        if (block.type === "blockMath") {
          return (
            <p key={index}>
              <code>[LaTeX: {block.latex}]</code>
            </p>
          );
        }

        const List = block.type === "orderedList" ? "ol" : "ul";

        return (
          <List
            key={index}
            className={
              block.type === "orderedList" ? "list-decimal pl-5" : "list-disc pl-5"
            }
          >
            {block.items.map((item, itemIndex) => (
              <li key={itemIndex}>
                <QuizInlineContent nodes={item.inlines} />
              </li>
            ))}
          </List>
        );
      })}
    </div>
  );
}