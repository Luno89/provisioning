import { beforeEach } from 'vitest'
import { configure } from '@testing-library/react'
import { hangLimitOf, tierOf } from '../../../../../tests/lib/timings'

beforeEach(({ task }) => {
  configure({ asyncUtilTimeout: hangLimitOf(tierOf(task.file.projectName ?? '')) })
})
