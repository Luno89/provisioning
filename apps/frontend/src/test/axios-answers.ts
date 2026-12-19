import { AxiosError, AxiosHeaders, type AxiosResponse } from 'axios'

export const answered = (status: number, data: unknown): AxiosError => {
  const config = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', data, headers: {}, config }
  return new AxiosError(`Request failed with status code ${status}`, status < 500 ? AxiosError.ERR_BAD_REQUEST : AxiosError.ERR_BAD_RESPONSE, config, {}, response)
}

export const unanswered = (): AxiosError => new AxiosError('Network Error', AxiosError.ERR_NETWORK, { headers: new AxiosHeaders() }, {})
