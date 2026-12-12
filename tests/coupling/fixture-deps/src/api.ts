import axios from 'axios';

export const projectsOf = async (): Promise<unknown> => (await axios.get('/api/projects')).data;
