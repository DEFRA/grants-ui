import { CleanWebpackPlugin } from 'clean-webpack-plugin'
import CopyPlugin from 'copy-webpack-plugin'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'path'
import TerserPlugin from 'terser-webpack-plugin'
import webpack from 'webpack'
import { WebpackAssetsManifest } from 'webpack-assets-manifest'
import { sassPaths } from './src/extended-forms-engine/index.js'

const { NODE_ENV = 'development' } = process.env

const require = createRequire(import.meta.url)
const dirname = path.dirname(fileURLToPath(import.meta.url))

const govukFrontendPath = path.dirname(require.resolve('govuk-frontend/package.json'))

const defraFormsPath = path.dirname(require.resolve('@defra/forms-engine-plugin/package.json'))
const interactiveMapPath = path.resolve(path.dirname(require.resolve('@defra/interactive-map')), '../..')

const ruleTypeAssetResource = 'asset/resource'

/**
 * @type {Configuration}
 */
export default {
  context: path.resolve(dirname, 'src/client'),
  entry: {
    application: {
      import: ['./javascripts/application.js', './stylesheets/application.scss']
    },
    'parcel-map': {
      import: ['./javascripts/parcel-map/index.js']
    },
    map: {
      import: ['./stylesheets/map.scss']
    },
    'parcel-select-page': {
      import: ['./javascripts/parcel-map/parcel-select-page.js']
    },
    'select-actions-page': {
      import: ['./javascripts/land-grants/select-actions-page.js']
    }
  },
  experiments: {
    outputModule: true
  },
  mode: NODE_ENV === 'production' ? 'production' : 'development',
  devtool: NODE_ENV === 'production' ? 'source-map' : 'inline-source-map',
  watchOptions: {
    aggregateTimeout: 200,
    poll: 1000
  },
  output: {
    filename:
      NODE_ENV === 'production' ? 'javascripts/[name].[contenthash:7].min.js' : 'javascripts/[name].[contenthash:7].js',

    chunkFilename:
      NODE_ENV === 'production' ? 'javascripts/[name].[chunkhash:7].min.js' : 'javascripts/[name].[chunkhash:7].js',

    path: path.join(dirname, '.public'),
    publicPath: '/public/',
    libraryTarget: 'module',
    module: true
  },
  resolve: {
    alias: {
      '~': dirname,
      '/public/assets': path.join(govukFrontendPath, 'dist/govuk/assets')
    }
  },
  module: {
    rules: [
      {
        test: /\.(js|mjs|scss)$/,
        loader: 'source-map-loader',
        enforce: 'pre'
      },
      {
        test: /\.js$/,
        loader: 'babel-loader',
        exclude: /node_modules/,
        options: {
          browserslistEnv: 'javascripts',
          cacheDirectory: true,
          extends: path.join(dirname, 'babel.config.cjs'),
          presets: [
            [
              '@babel/preset-env',
              {
                // Apply bug fixes to avoid transforms
                bugfixes: true,

                // Apply smaller "loose" transforms for browsers
                loose: true,

                // Skip CommonJS modules transform
                modules: false
              }
            ]
          ]
        }
      },
      {
        test: /\.scss$/,
        type: ruleTypeAssetResource,
        generator: {
          binary: false,
          filename:
            NODE_ENV === 'production'
              ? 'stylesheets/[name].[contenthash:7].min.css'
              : 'stylesheets/[name].[contenthash:7].css'
        },
        use: [
          'postcss-loader',
          {
            loader: 'sass-loader',
            options: {
              sassOptions: {
                loadPaths: [
                  path.join(dirname, 'src/client/stylesheets'),
                  ...sassPaths,
                  path.join(dirname, 'src/server/common/components'),
                  path.join(dirname, 'src/server/common/templates/partials'),
                  path.join(dirname, 'node_modules')
                ],
                quietDeps: true,
                sourceMapIncludeSources: true,
                style: 'expanded'
              },
              warnRuleAsWarning: true
            }
          }
        ]
      },
      {
        test: /\.(png|svg|jpe?g|gif)$/,
        type: ruleTypeAssetResource,
        generator: {
          filename: 'assets/images/[name][ext]'
        }
      },
      {
        test: /\.(ico)$/,
        type: ruleTypeAssetResource,
        generator: {
          filename: 'assets/images/[name][ext]'
        }
      },
      {
        test: /\.(woff|woff2|eot|ttf|otf)$/,
        type: ruleTypeAssetResource,
        generator: {
          filename: 'assets/fonts/[name][ext]'
        }
      }
    ]
  },
  optimization: {
    minimize: NODE_ENV === 'production',
    minimizer: [
      new TerserPlugin({
        terserOptions: {
          // Use webpack default compress options
          // https://webpack.js.org/configuration/optimization/#optimizationminimizer
          compress: { passes: 2 },

          // Allow Terser to remove @preserve comments
          format: { comments: false },

          // Include sources content from dependency source maps
          sourceMap: {
            includeSources: true
          },

          // Compatibility workarounds
          safari10: true
        }
      })
    ],

    // Skip bundling unused modules
    providedExports: true,
    sideEffects: true,
    usedExports: true
  },
  plugins: [
    // Only MapLibre is configured; the other interactive-map adapters are optional.
    new webpack.IgnorePlugin({
      resourceRegExp: /^(ol|proj4|@arcgis\/core)(\/|$)/,
      contextRegExp: /[/\\]@defra[/\\]interactive-map[/\\]/
    }),
    new CleanWebpackPlugin(),
    new WebpackAssetsManifest(),
    new CopyPlugin({
      patterns: [
        {
          from: path.join(govukFrontendPath, 'dist/govuk/assets'),
          to: 'assets'
        },
        {
          from: path.join(defraFormsPath, '.public/assets'),
          to: 'dxt-assets'
        },
        {
          from: path.join(dirname, 'src/client/assets'),
          to: 'assets/defra'
        },
        {
          from: path.join(interactiveMapPath, 'assets/images'),
          to: 'assets/interactive-map/assets/images'
        },
        {
          from: path.join(defraFormsPath, 'src/client/images/esri-logo.png'),
          to: 'assets/interactive-map/assets/images/esri-logo.png'
        }
      ]
    })
  ],
  stats: {
    errorDetails: true,
    loggingDebug: ['sass-loader'],
    preset: 'minimal'
  },
  target: 'browserslist:javascripts'
}

/**
 * @import { Configuration } from 'webpack'
 */
