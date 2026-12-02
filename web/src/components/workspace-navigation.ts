export interface WorkspaceSection {
  key: 'overview' | 'collection' | 'data' | 'reports';
  path: string;
  label: string;
  items: { path: string; label: string }[];
}

export const workspaceSections: WorkspaceSection[] = [
  { key: 'overview', path: '/', label: '首页', items: [] },
  { key: 'collection', path: '/collect', label: '采集任务', items: [
    { path: '/collect', label: '新建采集' }, { path: '/runs', label: '采集记录' },
    { path: '/upload', label: '导入数据' },
    { path: '/assets', label: '文件资产' },
  ] },
  { key: 'data', path: '/capture-reports', label: '数据采集报告', items: [] },
  { key: 'reports', path: '/performance-reports', label: '性能分析报告', items: [] },
];

export function sectionForPath(path: string) {
  if (path === '/settings') return undefined;
  const match = workspaceSections.find(section =>
    path === section.path || path.startsWith(section.path + '/')
  );
  if (match) return match;
  if (/^\/(prism-report|report-view|report-preview)/.test(path)) return workspaceSections.find(section => section.key === 'reports');
  return workspaceSections.find(section => section.key === (path === '/trends' ? 'overview' : 'collection'));
}
