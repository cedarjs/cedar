'use client'

import React from 'react'

import { Helmet as HelmetHead } from '@dr.pogodin/react-helmet'

// Ideally we wouldn't include this for non experiment builds
// But.... not worth the effort to remove it from bundle atm
import PortalHead from './PortalHead.js'

type ValueOrCollection<T> = T | ValueOrCollection<T>[] | Record<string, T>
type ParentValue = ValueOrCollection<string>

const EXCLUDE_PROPS = ['charSet']

// Tags that link preview bots only use when the value is an absolute URL
const URL_TAGS = new Set([
  'og:url',
  'og:image',
  'og:image:url',
  'og:image:secure_url',
  'og:video',
  'og:video:url',
  'og:video:secure_url',
  'og:audio',
  'og:audio:url',
  'og:audio:secure_url',
  'twitter:image',
])

let hasWarnedAboutRelativeUrl = false

function isAbsoluteUrl(value: string) {
  try {
    return Boolean(new URL(value))
  } catch {
    return false
  }
}

/**
 * The app's public URL, as configured by `siteUrl` in the `[web]` section of
 * cedar.toml, without a trailing slash. `undefined` when it isn't set, or
 * isn't an absolute http(s) URL.
 */
function getSiteUrl(): string | undefined {
  const configured: unknown = RWJS_ENV.RWJS_SITE_URL

  if (typeof configured !== 'string' || !configured.trim()) {
    return undefined
  }

  try {
    const url = new URL(configured.trim())

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return undefined
    }

    return url.origin + url.pathname.replace(/\/+$/, '')
  } catch {
    return undefined
  }
}

/**
 * Turns a relative URL into an absolute one, using the site URL as the base.
 * Absolute URLs are returned as they are. So are relative URLs when there is
 * no site URL to resolve them against.
 */
function toAbsoluteUrl(tagName: string, value: string): string {
  if (isAbsoluteUrl(value)) {
    return value
  }

  const siteUrl = getSiteUrl()

  if (!siteUrl) {
    if (process.env.NODE_ENV === 'development' && !hasWarnedAboutRelativeUrl) {
      hasWarnedAboutRelativeUrl = true
      console.warn(
        `<Metadata> got the relative URL "${value}" for ${tagName}. Link ` +
          'previews need an absolute URL. Set `siteUrl` in the `[web]` ' +
          'section of cedar.toml to have relative URLs turned into ' +
          'absolute ones.',
      )
    }

    return value
  }

  // A path from the root of the site is appended to the site URL, so that a
  // site URL with a path, like https://example.com/app, keeps its path.
  // `new URL()` would resolve it against the origin only.
  if (value.startsWith('/') && !value.startsWith('//')) {
    return siteUrl + value
  }

  try {
    return new URL(value, siteUrl + '/').href
  } catch {
    return value
  }
}

/**
 * The URL of the page being rendered, without query string and hash.
 * `undefined` when there is no site URL, or when the path of the page isn't
 * known. The path is known in the browser and during prerendering.
 */
function getPageUrl(): string | undefined {
  const siteUrl = getSiteUrl()
  const pathname: unknown = globalThis.location?.pathname

  if (!siteUrl || typeof pathname !== 'string') {
    return undefined
  }

  const pagePath = pathname.startsWith('/') ? pathname : '/' + pathname
  const site = new URL(siteUrl)

  // For an app served from a path, like https://example.com/app, the
  // browser's path already starts with the path of the site URL. The path of
  // a route that is being prerendered doesn't.
  if (
    site.pathname !== '/' &&
    (pagePath === site.pathname || pagePath.startsWith(site.pathname + '/'))
  ) {
    return site.origin + pagePath
  }

  return siteUrl + pagePath
}

/**
 * Whether an `og.image` value has the URL of an image in it. An image can be
 * a URL, an object with a `url` or `secure_url`, or an array of those. An
 * object with only other properties, like `width`, has no image URL.
 */
function hasImageUrl(image: unknown): boolean {
  if (typeof image === 'string') {
    return image.trim() !== ''
  }

  if (Array.isArray(image)) {
    return image.some(hasImageUrl)
  }

  if (typeof image === 'object' && image !== null) {
    return (
      ('url' in image && hasImageUrl(image.url)) ||
      ('secure_url' in image && hasImageUrl(image.secure_url))
    )
  }

  return false
}

const propToMetaTag = (
  parentKey: string,
  parentValue: ParentValue,
  options: { attr: 'name' | 'property' },
): React.JSX.Element | React.JSX.Element[] => {
  if (Array.isArray(parentValue)) {
    // array of attributes
    return parentValue.flatMap((value) => {
      return propToMetaTag(parentKey, value, options)
    })
  } else if (typeof parentValue === 'object') {
    // namespaced attributes, <meta> name attribute changes to 'property'
    return Object.entries(parentValue)
      .filter(([_, v]) => v !== null)
      .flatMap(([key, value]) => {
        return propToMetaTag(`${parentKey}:${key}`, value, { attr: 'property' })
      })
  } else {
    // plain text
    const content =
      typeof parentValue === 'string' && URL_TAGS.has(parentKey)
        ? toAbsoluteUrl(parentKey, parentValue)
        : parentValue
    const attributes = {
      [options['attr']]: parentKey,
      content,
    }
    return <meta {...attributes} />
  }
}

/**
 * Add commonly used `<meta>` tags for unfurling/seo purposes
 * using the open graph protocol https://ogp.me/
 *
 * Relative URLs in `og:image`, `og:url` and similar tags are turned into
 * absolute URLs when `siteUrl` is set in the `[web]` section of cedar.toml.
 *
 * @example
 * <Metadata title="About Page" og={{ image: "/static/about-og.png" }} />
 */
export const Metadata = (props: Record<string, any>) => {
  const { children, ...metaProps } = props

  let Head: typeof HelmetHead | typeof PortalHead = HelmetHead

  if (RWJS_ENV.RWJS_EXP_STREAMING_SSR) {
    Head = PortalHead
  }

  const tags: React.JSX.Element[] = Object.entries(metaProps)
    .filter(
      ([key, value]) =>
        !EXCLUDE_PROPS.includes(key) &&
        value !== null &&
        (key !== 'og' || value !== true),
    )
    .flatMap(([key, value]) => {
      return propToMetaTag(key, value, { attr: 'name' })
    })
    .filter((tag) => !!tag)

  // custom overrides
  if (metaProps.title) {
    ;[metaProps.title]
      .flat()
      .reverse()
      .map((title) => {
        tags.unshift(<title>{title}</title>)
      })
  }

  if (metaProps.charSet) {
    tags.push(<meta charSet={metaProps.charSet} />)
  }

  if (metaProps.og) {
    // add title and og:title
    if (metaProps.title && !metaProps.og.title && metaProps.og.title !== null) {
      tags.push(<meta property="og:title" content={metaProps.title} />)
    }

    // add og:description
    if (
      metaProps.description &&
      !metaProps.og.description &&
      metaProps.og.description !== null
    ) {
      tags.push(
        <meta property="og:description" content={metaProps.description} />,
      )
    }

    // add og:type
    if (!metaProps.og.type && metaProps.og.type !== null) {
      tags.push(<meta property="og:type" content="website" />)
    }

    // add og:url
    if (metaProps.og.url === undefined) {
      const pageUrl = getPageUrl()

      if (pageUrl) {
        tags.push(<meta property="og:url" content={pageUrl} />)
      }
    }

    // add twitter:card
    if (
      metaProps.twitter !== null &&
      metaProps.twitter?.card === undefined &&
      metaProps['twitter:card'] === undefined
    ) {
      const card = hasImageUrl(metaProps.og.image)
        ? 'summary_large_image'
        : 'summary'

      tags.push(<meta property="twitter:card" content={card} />)
    }
  }

  return (
    <Head>
      {tags.map((tag, i) => React.cloneElement(tag, { key: i }))}
      {children}
    </Head>
  )
}
