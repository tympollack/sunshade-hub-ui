import fs from 'node:fs'
import path from 'node:path'

const PAGE_FILE_PATTERN = /^page\.(?:js|jsx|ts|tsx)$/
const routeMatchersCache = new Map()

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isOmittedSegment(segment) {
  return (
    (segment.startsWith('(') && segment.endsWith(')')) ||
    segment.startsWith('@')
  )
}

function scanAppDirectory(directory, segments = []) {
  if (!fs.existsSync(directory)) return []

  const routes = []
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name)

    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      if (entry.name.startsWith('_')) continue

      const nextSegments = isOmittedSegment(entry.name)
        ? segments
        : [...segments, entry.name]
      routes.push(...scanAppDirectory(entryPath, nextSegments))
      continue
    }

    if (entry.isFile() && PAGE_FILE_PATTERN.test(entry.name)) {
      routes.push(segments)
    }
  }

  return routes
}

function routeToRegExp(segments) {
  if (segments.length === 0) return /^\/$/

  let pattern = '^'
  for (const segment of segments) {
    if (/^\[\.\.\.[^\]]+\]$/.test(segment)) {
      pattern += '(?:/.+)'
    } else if (/^\[\[\.\.\.[^\]]+\]\]$/.test(segment)) {
      pattern += '(?:/(?:.*))?'
    } else if (/^\[[^\]]+\]$/.test(segment)) {
      pattern += '/[^/]+'
    } else {
      pattern += `/${escapeRegExp(segment)}`
    }
  }

  return new RegExp(`${pattern}$`)
}

function getRootDirectories(context) {
  const rootDir = context.settings.next?.rootDir
  const configuredRoots = Array.isArray(rootDir) ? rootDir : [rootDir]
  const roots = configuredRoots.filter((value) => typeof value === 'string')

  return roots.length > 0 ? roots : [context.cwd ?? process.cwd()]
}

function getRouteMatchers(context) {
  const appDirectories = getRootDirectories(context)
    .flatMap((rootDir) => [
      path.join(rootDir, 'app'),
      path.join(rootDir, 'src', 'app'),
    ])
    .filter((directory) => fs.existsSync(directory))

  const cacheKey = appDirectories.join('\0')
  if (!routeMatchersCache.has(cacheKey)) {
    routeMatchersCache.set(
      cacheKey,
      appDirectories.flatMap((directory) =>
        scanAppDirectory(directory).map((segments) => routeToRegExp(segments)),
      ),
    )
  }

  return routeMatchersCache.get(cacheKey)
}

function getAttribute(node, name) {
  return node.attributes.find(
    (attribute) =>
      attribute.type === 'JSXAttribute' && attribute.name.name === name,
  )
}

function getStaticStringValue(value) {
  if (!value) return null

  if (value.type === 'Literal') {
    return typeof value.value === 'string' ? value.value : null
  }

  if (value.type !== 'JSXExpressionContainer') return null

  const expression = value.expression
  if (expression.type === 'Literal') {
    return typeof expression.value === 'string' ? expression.value : null
  }

  if (
    expression.type === 'TemplateLiteral' &&
    expression.expressions.length === 0 &&
    expression.quasis.length === 1
  ) {
    return expression.quasis[0].value.cooked
  }

  return null
}

function normalizeInternalPathname(href) {
  if (!href.startsWith('/') || href.startsWith('//')) return null

  const pathname = href.split(/[?#]/, 1)[0]
  if (!pathname.startsWith('/')) return null
  if (pathname === '/') return pathname

  return pathname.replace(/\/+$/, '')
}

const noHtmlLinkForPagesRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Prevent usage of `<a>` elements to navigate to internal Next.js App Router pages.',
    },
    schema: [],
    messages: {
      useLink:
        'Do not use an `<a>` element to navigate to `{{pathname}}`. Use `<Link />` from `next/link` instead.',
    },
  },
  create(context) {
    const routeMatchers = getRouteMatchers(context)
    if (routeMatchers.length === 0) return {}

    return {
      JSXOpeningElement(node) {
        if (node.name.type !== 'JSXIdentifier' || node.name.name !== 'a') return
        if (getAttribute(node, 'download')) return

        const target = getAttribute(node, 'target')
        if (getStaticStringValue(target?.value) === '_blank') return

        const href = getAttribute(node, 'href')
        const hrefValue = getStaticStringValue(href?.value)
        if (!hrefValue) return

        const pathname = normalizeInternalPathname(hrefValue)
        if (!pathname) return

        if (routeMatchers.some((routeMatcher) => routeMatcher.test(pathname))) {
          context.report({
            node,
            messageId: 'useLink',
            data: { pathname },
          })
        }
      },
    }
  },
}

export default noHtmlLinkForPagesRule
