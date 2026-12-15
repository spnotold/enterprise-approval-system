import { http } from '../http'
import type { ChangePasswordRequest, Me, UserBrief } from '../types'

export interface Delegation {
  id: number
  delegator: UserBrief
  delegate: UserBrief
  startDate: string
  endDate: string
  reason: string
  status: 'SCHEDULED' | 'ACTIVE' | 'EXPIRED' | 'REVOKED'
}

export interface CreateDelegationRequest {
  delegateId: number
  startDate: string
  endDate: string
  reason: string
}

export const me = {
  get: () => http.get<Me>('/me'),
  /** 成功后其他设备上的登录失效，当前端需重新登录 */
  changePassword: (body: ChangePasswordRequest) => http.put<void>('/me/password', body),
  updatePreferences: (body: { emailNotify: boolean }) => http.put<Me>('/me/preferences', body),
  delegations: () => http.get<Delegation[]>('/me/delegations'),
  delegationCandidates: () => http.get<UserBrief[]>('/me/delegations/candidates'),
  createDelegation: (body: CreateDelegationRequest) => http.post<void>('/me/delegations', body),
  revokeDelegation: (id: number) => http.post<void>(`/me/delegations/${id}/revoke`),
}
