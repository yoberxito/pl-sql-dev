// Opaque regions come first so the caller can distinguish code from comments and literals.
export const oracleSqlTokens = /--[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|(?:n?q)'(?:\[[\s\S]*?(?:\]'|$)|\{[\s\S]*?(?:\}'|$)|\([\s\S]*?(?:\)'|$)|<[\s\S]*?(?:>'|$)|([^\s])[\s\S]*?(?:\1'|$))|n?'(?:''|[^'])*?(?:'(?!')|$)|"(?:""|[^"])*?(?:"(?!")|$)|:[\w$#]+|[a-z_][\w$#]*|[0-9]+|[;\/]|[^\s]/gi;
