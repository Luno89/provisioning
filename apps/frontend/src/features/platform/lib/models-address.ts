import { formatHash } from './route'

export const modelsHash = (): string => formatHash('models')

export const runModelHash = (machine?: string): string => formatHash('models', machine === undefined ? ['run'] : ['run', machine])
