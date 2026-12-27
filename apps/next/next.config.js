const path = require('path')
const { createNextSecurityHeaders } = require('@digitalcanopy/security/next')
const { createSunshadeCspDirectives } = require('@digitalcanopy/security')

const cspDirectives = createSunshadeCspDirectives({
  environment: 'production',
  additionalConnectSrc: ['https://*.sunshade.icu', 'wss://*.sunshade.icu'],
  additionalImgSrc: ['https://*.sunshade.icu', 'https://*.r2.dev'],
})
/**
 * @type {import('next').NextConfig}
 */
const withTurpopack = {
  turbopack: {
    resolveAlias: {
      'react-native': 'react-native-web',
      'react-native/Libraries/EventEmitter/RCTDeviceEventEmitter$':
        'react-native-web/dist/vendor/react-native/NativeEventEmitter/RCTDeviceEventEmitter',
      'react-native/Libraries/vendor/emitter/EventEmitter$':
        'react-native-web/dist/vendor/react-native/emitter/EventEmitter',
      'react-native/Libraries/EventEmitter/NativeEventEmitter$':
        'react-native-web/dist/vendor/react-native/NativeEventEmitter',
    },
    resolveExtensions: [
      '.web.js',
      '.web.jsx',
      '.web.ts',
      '.web.tsx',

      '.js',
      '.mjs',
      '.tsx',
      '.ts',
      '.jsx',
      '.json',
      '.wasm',
    ],
    root: path.resolve(__dirname, '../..'),
  },
}

/**
 * @type {import('next').NextConfig}
 */
module.exports = {
  // Monorepo: trace from the repo root so the hoisted root package-lock.json is reachable.
  outputFileTracingRoot: path.resolve(__dirname, '../..'),
  outputFileTracingIncludes: {
    '/api/health': ['./package.json', '../../package.json', '../../package-lock.json'],
  },
  transpilePackages: [
    'react-native',
    'react-native-web',
    'solito',
    'moti',
    'react-native-gesture-handler',
    '@digitalcanopy/supabase',
    '@digitalcanopy/ui',
  ],

  compiler: {
    define: {
      __DEV__: JSON.stringify(process.env.NODE_ENV !== 'production'),
    },
  },
  reactStrictMode: false, // reanimated doesn't support this on web

  async headers() {
    return createNextSecurityHeaders({
      environment: 'production',
      csp: cspDirectives,
      // Keep Report-Only until per-request nonce middleware authorizes Next.js inline bootstrap scripts (TASK-SEC-CSP-ROLLOUT).
      cspReportOnly: true,
      permissionsPolicy: {
        camera: ['self'],
        microphone: ['self'],
        geolocation: ['self'],
      },
      hsts: true,
      additionalRoutes: [
        {
          source: '/reset-password',
          headers: [
            {
              key: 'Referrer-Policy',
              value: 'no-referrer',
            },
          ],
        },
        {
          source: '/reset-password/:path*',
          headers: [
            {
              key: 'Referrer-Policy',
              value: 'no-referrer',
            },
          ],
        },
      ],
    })
  },

  ...withTurpopack,
}
