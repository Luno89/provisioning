import { beforeEach } from 'vitest'
import { configure } from '@testing-library/react'
import { FLAT_AT_LEAST, tierOf } from '../../../../../tests/lib/timings'

beforeEach(({ task }) => {
  configure({ asyncUtilTimeout: FLAT_AT_LEAST[tierOf(task.file.projectName ?? '')] * 1000 })
})
