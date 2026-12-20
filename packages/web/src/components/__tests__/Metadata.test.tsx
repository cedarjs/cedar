import React from 'react'

import { render } from '@testing-library/react'
import { describe, beforeAll, afterEach, it, expect, vi } from 'vitest'

import { Metadata } from '../Metadata.js'

// DOCS: can return a structured object from the database and just give it to `og` and it works

describe('Metadata', () => {
  beforeAll(() => {
    // TODO: remove this once SSR is released
    // this is just a workaround so we force the usage of PortalHead instead of Helmet for testing
    globalThis.RWJS_ENV = {
      RWJS_EXP_STREAMING_SSR: true,
    }
  })

  it('renders nothing if no props or children', () => {
    const input = <Metadata />
    const output = <></>

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toEqual(render(output, { container: document.head }).container.innerHTML)
  })

  it('renders non-namespaced props', () => {
    const input = <Metadata title="My Title" />
    const output = (
      <>
        <meta name="title" content="My Title" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('renders children', () => {
    const input = (
      <Metadata>
        <meta name="foo" content="bar" />
      </Metadata>
    )
    const output = (
      <>
        <meta name="foo" content="bar" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('renders props and children', () => {
    const input = (
      <Metadata title="My Title">
        <meta httpEquiv="refresh" content="30" />
      </Metadata>
    )
    const output = (
      <>
        <meta name="title" content="My Title" />
        <meta httpEquiv="refresh" content="30" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('renders first-level namespaced props', () => {
    const input = <Metadata og={{ image: 'http://host.test/image.jpg' }} />
    const output = (
      <>
        <meta property="og:image" content="http://host.test/image.jpg" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('renders multiple first-level namespaced props', () => {
    const input = (
      <Metadata
        og={{ image: 'http://host.test/image.jpg' }}
        twitter={{ card: 'summary' }}
      />
    )
    const output = (
      <>
        <meta property="og:image" content="http://host.test/image.jpg" />
        <meta property="twitter:card" content="summary" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('renders second-level namespaced props', () => {
    const input = <Metadata og={{ image: { width: 100 } }} />
    const output = (
      <>
        <meta property="og:image:width" content="100" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('renders combined first-level and second-level namespaced props', () => {
    const input = (
      <Metadata
        og={{
          image: 'http://host.test/image.jpg',
          display: { type: 'screen' },
        }}
      />
    )
    const output = (
      <>
        <meta property="og:image" content="http://host.test/image.jpg" />
        <meta property="og:display:type" content="screen" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('renders an array of non-namespaced props', () => {
    const input = <Metadata title={['Title 1', 'Title 2']} />
    const output = (
      <>
        <meta name="title" content="Title 1" />
        <meta name="title" content="Title 2" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('renders an array of namespaced props', () => {
    const input = (
      <Metadata
        og={{
          image: ['http://host.test/image1.jpg', 'http://host.test/image2.jpg'],
        }}
      />
    )
    const output = (
      <>
        <meta property="og:image" content="http://host.test/image1.jpg" />
        <meta property="og:image" content="http://host.test/image2.jpg" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('renders a mixture of namespaced array strings and objects', () => {
    const input = (
      <Metadata
        og={{
          image: [
            'http://host.test/image1.jpg',
            { width: 1024, height: 768 },
            'http://host.test/image2.jpg',
            'http://host.test/image3.jpg',
            { width: 640 },
            { height: 480 },
          ],
        }}
      />
    )
    const output = (
      <>
        <meta property="og:image" content="http://host.test/image1.jpg" />
        <meta property="og:image:width" content="1024" />
        <meta property="og:image:height" content="768" />
        <meta property="og:image" content="http://host.test/image2.jpg" />
        <meta property="og:image" content="http://host.test/image3.jpg" />
        <meta property="og:image:width" content="640" />
        <meta property="og:image:height" content="480" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('adds a <title> tag if `title` attribute present', () => {
    const input = <Metadata title="My Title" />
    const output = (
      <>
        <title>My Title</title>
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('adds multiple <title> tags in proper order if `title` attribute is an array', () => {
    const input = <Metadata title={['Title 1', 'Title 2']} />
    const output = (
      <>
        <title>Title 1</title>
        <title>Title 2</title>
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('adds an `og:title` tag if any `og` key present', () => {
    const input = <Metadata title="My Title" og />
    const output = (
      <>
        <meta name="title" content="My Title" />
        <meta property="og:title" content="My Title" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('does not automatically add `og:title` if already present', () => {
    const input = <Metadata title="My Title" og={{ title: 'OG Title' }} />
    const output = (
      <>
        <meta name="title" content="My Title" />
        <meta property="og:title" content="OG Title" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('does not automatically add `og:title` if set to null', () => {
    const input = <Metadata title="My Title" og={{ title: null }} />
    const output = (
      <>
        <meta name="og:title" content="My Title" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).not.toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('adds an `og:description` tag if any `og` key present', () => {
    const input = <Metadata description="Lorem ipsum" og />
    const output = (
      <>
        <meta name="description" content="Lorem ipsum" />
        <meta property="og:description" content="Lorem ipsum" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('does not automatically add `og:description` if already present', () => {
    const input = (
      <Metadata
        description="Lorem ipsum"
        og={{ description: 'Dolar sit amet' }}
      />
    )
    const output = (
      <>
        <meta name="description" content="Lorem ipsum" />
        <meta property="og:description" content="Dolar sit amet" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('does not automatically add `og:description` if set to null', () => {
    const input = (
      <Metadata description="Lorem ipsum" og={{ description: null }} />
    )
    const output = (
      <>
        <meta property="og:description" content="Lorem ipsum" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).not.toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('adds an `og:type` tag if any `og` key present', () => {
    const input = <Metadata rel="test" og />
    const output = (
      <>
        <meta property="og:type" content="website" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('does not automatically add `og:type` if already present', () => {
    const input = <Metadata og={{ type: 'article' }} />
    const output = (
      <>
        <meta property="og:type" content="article" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('does not automatically add `og:type` if set to null', () => {
    const input = <Metadata og={{ type: null }} />
    const output = (
      <>
        <meta property="og:type" content="website" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).not.toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('does not create a standard name/content tag for the `charSet` prop', () => {
    const input = <Metadata charSet="utf-8" />
    const output = (
      <>
        <meta name="charSet" content="utf-8" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).not.toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('adds a special `charSet` meta tag if `charSet` prop present', () => {
    const input = <Metadata charSet="utf-8" />
    const output = (
      <>
        <meta charSet="utf-8" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toContain(
      render(output, { container: document.head }).container.innerHTML,
    )
  })

  it('renders a typical collection of <meta> tags', () => {
    const input = (
      <Metadata
        title="My Title"
        description="Lorem ipsum"
        charSet="utf-8"
        locale="en-US"
        og={{
          image: ['http://host.test/image1.jpg', { width: 1024, height: 768 }],
        }}
        twitter={{
          card: 'summary',
          site: '@username',
        }}
      />
    )
    const output = (
      <>
        <title>My Title</title>
        <meta name="title" content="My Title" />
        <meta name="description" content="Lorem ipsum" />
        <meta name="locale" content="en-US" />
        <meta property="og:image" content="http://host.test/image1.jpg" />
        <meta property="og:image:width" content="1024" />
        <meta property="og:image:height" content="768" />
        <meta property="twitter:card" content="summary" />
        <meta property="twitter:site" content="@username" />
        <meta charSet="utf-8" />
        <meta property="og:title" content="My Title" />
        <meta property="og:description" content="Lorem ipsum" />
        <meta property="og:type" content="website" />
      </>
    )

    expect(
      render(input, { container: document.head }).container.innerHTML,
    ).toEqual(render(output, { container: document.head }).container.innerHTML)
  })

  describe('twitter:card', () => {
    it('defaults to `summary` when `og` is used without an image', () => {
      const html = renderToHead(<Metadata title="My Title" og />)

      expect(html).toContain('<meta property="twitter:card" content="summary">')
    })

    it('defaults to `summary_large_image` when there is an `og:image`', () => {
      const html = renderToHead(
        <Metadata og={{ image: 'http://host.test/image.jpg' }} />,
      )

      expect(html).toContain(
        '<meta property="twitter:card" content="summary_large_image">',
      )
    })

    it('defaults to `summary_large_image` for an image object or array with a URL', () => {
      for (const image of [
        { url: 'http://host.test/image.jpg', width: 1024 },
        { secure_url: 'https://host.test/image.jpg' },
        ['http://host.test/image.jpg', { width: 1024, height: 768 }],
      ]) {
        const html = renderToHead(<Metadata og={{ image }} />)

        expect(html).toContain(
          '<meta property="twitter:card" content="summary_large_image">',
        )
      }
    })

    it('defaults to `summary` when the image has no URL', () => {
      for (const image of [{ width: 100 }, { url: null }, [], '']) {
        const html = renderToHead(<Metadata og={{ image }} />)

        expect(html).toContain(
          '<meta property="twitter:card" content="summary">',
        )
      }
    })

    it('is not added when `og` is not used', () => {
      const html = renderToHead(<Metadata title="My Title" />)

      expect(html).not.toContain('twitter:card')
    })

    it('uses the card set with the `twitter` prop', () => {
      const html = renderToHead(
        <Metadata
          og={{ image: 'http://host.test/image.jpg' }}
          twitter={{ card: 'app' }}
        />,
      )

      expect(html).toContain('<meta property="twitter:card" content="app">')
      expect(html.match(/twitter:card/g)).toHaveLength(1)
    })

    it('is not added when `twitter.card` is null', () => {
      const html = renderToHead(<Metadata og twitter={{ card: null }} />)

      expect(html).not.toContain('twitter:card')
    })
  })

  describe('without a site URL', () => {
    afterEach(() => {
      vi.unstubAllEnvs()
      vi.restoreAllMocks()
    })

    it('leaves relative URLs as they are', () => {
      const html = renderToHead(
        <Metadata og={{ image: '/images/cover.jpg' }} />,
      )

      expect(html).toContain(
        '<meta property="og:image" content="/images/cover.jpg">',
      )
    })

    it('does not add `og:url`', () => {
      const html = renderToHead(<Metadata og />)

      expect(html).not.toContain('og:url')
    })

    it('ignores a site URL that is not an absolute http(s) URL', () => {
      for (const siteUrl of ['example.com', '/app', 'ftp://example.com', '']) {
        globalThis.RWJS_ENV.RWJS_SITE_URL = siteUrl

        const html = renderToHead(
          <Metadata og={{ image: '/images/cover.jpg' }} />,
        )

        expect(html).toContain(
          '<meta property="og:image" content="/images/cover.jpg">',
        )
        expect(html).not.toContain('og:url')
      }

      delete globalThis.RWJS_ENV.RWJS_SITE_URL
    })

    it('warns about a relative URL in development', () => {
      vi.stubEnv('NODE_ENV', 'development')
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

      renderToHead(<Metadata og={{ image: '/images/cover.jpg' }} />)
      renderToHead(<Metadata og={{ image: '/images/other.jpg' }} />)

      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0][0]).toContain('/images/cover.jpg')
      expect(warn.mock.calls[0][0]).toContain('siteUrl')
    })
  })

  describe('with a site URL', () => {
    beforeAll(() => {
      globalThis.RWJS_ENV.RWJS_SITE_URL = 'https://example.com/'
      window.history.pushState({}, '', '/recipes/pancakes?ref=home#top')

      return () => {
        delete globalThis.RWJS_ENV.RWJS_SITE_URL
        window.history.pushState({}, '', '/')
      }
    })

    it('turns relative URLs into absolute ones', () => {
      const html = renderToHead(
        <Metadata
          og={{
            image: '/images/cover.jpg',
            video: 'videos/intro.mp4',
            audio: { secure_url: '//cdn.example.org/intro.mp3' },
          }}
          twitter={{ image: '/images/twitter.jpg' }}
        />,
      )

      expect(html).toContain(
        '<meta property="og:image" content="https://example.com/images/cover.jpg">',
      )
      expect(html).toContain(
        '<meta property="og:video" content="https://example.com/videos/intro.mp4">',
      )
      expect(html).toContain(
        '<meta property="og:audio:secure_url" content="https://cdn.example.org/intro.mp3">',
      )
      expect(html).toContain(
        '<meta property="twitter:image" content="https://example.com/images/twitter.jpg">',
      )
    })

    it('leaves absolute URLs as they are', () => {
      const html = renderToHead(
        <Metadata
          og={{ image: 'http://host.test', url: 'http://host.test/a' }}
        />,
      )

      expect(html).toContain(
        '<meta property="og:image" content="http://host.test">',
      )
      expect(html).toContain(
        '<meta property="og:url" content="http://host.test/a">',
      )
    })

    it('resolves nested and repeated image URLs, but not other image properties', () => {
      const html = renderToHead(
        <Metadata
          og={{
            image: [
              '/images/one.jpg',
              { url: '/images/two.jpg', width: 1024, alt: '/not/a/url' },
            ],
          }}
        />,
      )

      expect(html).toContain(
        '<meta property="og:image" content="https://example.com/images/one.jpg">',
      )
      expect(html).toContain(
        '<meta property="og:image:url" content="https://example.com/images/two.jpg">',
      )
      expect(html).toContain('<meta property="og:image:width" content="1024">')
      expect(html).toContain(
        '<meta property="og:image:alt" content="/not/a/url">',
      )
    })

    it('does not resolve URLs in other tags', () => {
      const html = renderToHead(<Metadata og={{ see_also: '/other' }} />)

      expect(html).toContain('<meta property="og:see_also" content="/other">')
    })

    it('keeps the path of the site URL', () => {
      globalThis.RWJS_ENV.RWJS_SITE_URL = 'https://example.com/app/'

      const html = renderToHead(
        <Metadata og={{ image: '/images/cover.jpg', video: 'intro.mp4' }} />,
      )

      globalThis.RWJS_ENV.RWJS_SITE_URL = 'https://example.com/'

      expect(html).toContain(
        '<meta property="og:image" content="https://example.com/app/images/cover.jpg">',
      )
      expect(html).toContain(
        '<meta property="og:video" content="https://example.com/app/intro.mp4">',
      )
      expect(html).toContain(
        '<meta property="og:url" content="https://example.com/app/recipes/pancakes">',
      )
    })

    it('does not repeat the path of the site URL when the page path has it', () => {
      globalThis.RWJS_ENV.RWJS_SITE_URL = 'https://example.com/app'
      window.history.pushState({}, '', '/app/recipes/pancakes')

      const nested = renderToHead(<Metadata og />)

      window.history.pushState({}, '', '/app')

      const root = renderToHead(<Metadata og />)

      window.history.pushState({}, '', '/apple/pie')

      const otherPath = renderToHead(<Metadata og />)

      globalThis.RWJS_ENV.RWJS_SITE_URL = 'https://example.com/'
      window.history.pushState({}, '', '/recipes/pancakes?ref=home#top')

      expect(nested).toContain(
        '<meta property="og:url" content="https://example.com/app/recipes/pancakes">',
      )
      expect(root).toContain(
        '<meta property="og:url" content="https://example.com/app">',
      )
      expect(otherPath).toContain(
        '<meta property="og:url" content="https://example.com/app/apple/pie">',
      )
    })

    it('adds `og:url` for the current page, without query string and hash', () => {
      const html = renderToHead(<Metadata title="Pancakes" og />)

      expect(html).toContain(
        '<meta property="og:url" content="https://example.com/recipes/pancakes">',
      )
    })

    it('resolves a relative `og:url` and does not add a second one', () => {
      const html = renderToHead(<Metadata og={{ url: '/pancakes' }} />)

      expect(html).toContain(
        '<meta property="og:url" content="https://example.com/pancakes">',
      )
      expect(html.match(/og:url/g)).toHaveLength(1)
    })

    it('does not add `og:url` if set to null', () => {
      const html = renderToHead(<Metadata og={{ url: null }} />)

      expect(html).not.toContain('og:url')
    })

    it('does not add `og:url` when `og` is not used', () => {
      const html = renderToHead(<Metadata title="Pancakes" />)

      expect(html).not.toContain('og:url')
    })
  })
})

function renderToHead(element: React.ReactElement) {
  return render(element, { container: document.head }).container.innerHTML
}
