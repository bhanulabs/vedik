import { ListPage } from '../src/ui/list-page';

const fake = { load: async () => ['a', 'b'] };
new ListPage(fake).render();
