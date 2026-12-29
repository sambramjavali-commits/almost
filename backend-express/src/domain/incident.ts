export type IncidentStatus = 'reported' | 'acknowledged' | 'investigating' | 'closed';

export function canTransitionIncident(current: IncidentStatus, next: IncidentStatus): boolean {
  return (current === 'reported' && next === 'acknowledged') ||
    (current === 'acknowledged' && next === 'investigating');
}
