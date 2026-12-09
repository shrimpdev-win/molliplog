import { tr } from '../i18n';
import { Component, type ReactNode } from 'react';

/** Keep the store and navigation alive if a screen or its lazy chunk fails. */
export class ViewBoundary extends Component<{
  children: ReactNode;
  onBackup: () => void;
  backupBusy: boolean;
  backupError: string;
  onCancelBackup: () => void;
  onHome: () => void;
  onRetry: () => void;
}, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <section className="card page" role="alert">
      <h1>{tr("화면을 표시하지 못했어요")}</h1>
      <p>{tr("현재 작업은 유지하고 있어요. 먼저 백업을 내려받거나 타이머 화면으로 돌아갈 수 있어요.")}</p>
      <div className="btn-row">
        <button className="btn" disabled={this.props.backupBusy} onClick={this.props.onBackup}>{tr("현재 작업 백업")}</button>
        {this.props.backupBusy && <><span role="status">{tr("현재 작업 백업을 만들고 있어요…")}</span><button className="btn" onClick={this.props.onCancelBackup}>{tr("백업 만들기 취소")}</button></>}
        <button className="btn" onClick={() => { this.setState({ failed: false }); this.props.onHome(); }}>{tr("타이머로 돌아가기")}</button>
        <button className="btn" onClick={() => { this.props.onRetry(); this.setState({ failed: false }); }}>{tr("화면 다시 표시")}</button>
      </div>
      {this.props.backupError && <p role="alert">{this.props.backupError}</p>}
    </section>;
  }
}
