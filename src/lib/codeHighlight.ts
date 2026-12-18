import { HighlightStyle } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'

export const codeHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.modifier, t.operatorKeyword], class: 'code-token-keyword' },
  { tag: [t.variableName, t.propertyName, t.definition(t.propertyName)], class: 'code-token-variable' },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName],
    class: 'code-token-function',
  },
  { tag: [t.number, t.bool, t.null, t.atom, t.constant(t.variableName)], class: 'code-token-literal' },
  { tag: [t.typeName, t.className, t.namespace, t.tagName], class: 'code-token-type' },
  { tag: [t.string, t.regexp, t.special(t.string), t.attributeValue], class: 'code-token-string' },
  { tag: [t.comment, t.lineComment, t.blockComment], class: 'code-token-comment' },
  { tag: [t.heading, t.strong], class: 'code-token-heading' },
  { tag: [t.link, t.url, t.attributeName], class: 'code-token-link' },
  { tag: [t.operator, t.bracket, t.punctuation], class: 'code-token-punctuation' },
  { tag: t.invalid, class: 'code-token-invalid' },
])
