import type { WebDeployment, WebEnvironment, WebObservation, WebProject } from '@/lib/web-ops';

type EnvironmentObservation = WebObservation['environments'][number];

export const deploymentStatus: Record<WebDeployment['status'], string> = {
  queued: '排队中',
  deploying: '部署中',
  ready: '部署成功',
  failed: '部署失败',
};

export const environmentName: Record<WebEnvironment, string> = {
  production: '生产环境',
  preview: '预览环境',
};

export const runtimeName: Record<WebProject['runtime'], string> = {
  node: 'Node.js',
  static: '静态站点',
};

export function applicationState(probe?: EnvironmentObservation['origin']) {
  switch (probe?.state) {
    case 'ready':
      return '已就绪';
    case 'not_ready':
      return '未就绪';
    default:
      return '探测不可用';
  }
}

export function publicEntryState(probe?: EnvironmentObservation['publicProbe']) {
  switch (probe?.state) {
    case 'reachable':
      return '可访问';
    case 'access_required':
      return '需登录 Cloudflare Access';
    case 'http_error':
      return probe.httpStatus === null ? 'HTTP 请求失败' : `HTTP ${probe.httpStatus}`;
    case 'not_checked':
      return '未启用公网探测';
    default:
      return '探测不可用';
  }
}

export function processState(state: string | null) {
  switch (state) {
    case 'active':
      return '运行中';
    case 'inactive':
      return '已停止';
    case 'failed':
      return '运行失败';
    case 'activating':
      return '启动中';
    case 'deactivating':
      return '停止中';
    case 'reloading':
    case 'refreshing':
      return '重新加载中';
    case 'maintenance':
      return '维护中';
    default:
      return '状态未知';
  }
}
