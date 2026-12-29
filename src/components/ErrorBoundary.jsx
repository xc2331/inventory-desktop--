import { Component } from 'react'
import { I18nContext } from '../lib/i18n'

/**
 * React 错误边界：捕获子组件渲染错误，避免整个应用白屏。
 * 生产环境下显示友好提示与重试按钮，开发环境下保留控制台错误。
 */
export default class ErrorBoundary extends Component {
  static contextType = I18nContext
  constructor(props) {
    super(props)
    this.state = { hasError: false, error: null, errorInfo: null, showStack: false, showJsStack: false }
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error }
  }

  componentDidCatch(error, errorInfo) {
    console.error('[ErrorBoundary] 组件渲染错误:', error, errorInfo)
    this.setState({ errorInfo })
  }

  t(key) {
    const ctx = this.context
    return ctx ? ctx.t(key) : key
  }

  render() {
    const t = this.t.bind(this)
    if (this.state.hasError) {
      const stack = this.state.errorInfo?.componentStack || ''
      return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-4 bg-bg p-6 text-center">
          <div className="rounded-2xl bg-surface p-6 shadow-card ring-1 ring-border max-w-2xl w-full">
            <h2 className="mb-2 text-base font-semibold text-text-primary">{t('error_pageCrashed')}</h2>
            <p className="mb-4 text-xs leading-relaxed text-text-secondary">
              当前页面发生渲染错误，请尝试返回或刷新。如果问题持续存在，请把下方错误信息反馈给开发者。
            </p>
            {this.state.error?.message && (
              <p className="mb-3 rounded-lg bg-danger/10 p-2 text-[11px] text-danger font-mono break-all">
                {this.state.error.message}
              </p>
            )}
            {this.state.error?.stack && (
              <div className="mb-3 text-left">
                <button
                  type="button"
                  onClick={() => this.setState((s) => ({ showJsStack: !s.showJsStack }))}
                  className="mb-2 text-[11px] text-primary hover:underline"
                >
                  {this.state.showJsStack ? '隐藏 JS 调用栈' : '查看 JS 调用栈'}
                </button>
                {this.state.showJsStack && (
                  <pre className="max-h-60 overflow-auto rounded-lg bg-bg p-3 text-[10px] text-text-secondary font-mono break-all ring-1 ring-border">
                    {this.state.error.stack}
                  </pre>
                )}
              </div>
            )}
            {stack && (
              <div className="mb-4 text-left">
                <button
                  type="button"
                  onClick={() => this.setState((s) => ({ showStack: !s.showStack }))}
                  className="mb-2 text-[11px] text-primary hover:underline"
                >
                  {this.state.showStack ? '隐藏堆栈' : '查看组件堆栈'}
                </button>
                {this.state.showStack && (
                  <pre className="max-h-60 overflow-auto rounded-lg bg-bg p-3 text-[10px] text-text-secondary font-mono break-all ring-1 ring-border">
                    {stack}
                  </pre>
                )}
              </div>
            )}
            <div className="flex justify-center gap-2">
              {this.props.onBack && (
                <button
                  onClick={this.props.onBack}
                  className="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text-secondary transition-smooth hover:bg-surface-hover"
                >
                  返回
                </button>
              )}
              <button
                onClick={() => {
                  if (this.props.onRetry) this.props.onRetry()
                  this.setState({ hasError: false, error: null, errorInfo: null, showStack: false, showJsStack: false })
                }}
                className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-white shadow-sm transition-smooth hover:bg-primary-hover"
              >
                {t('btn_retry')}
              </button>
            </div>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
