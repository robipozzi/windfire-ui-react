import { vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AuthProvider } from '../auth/AuthContext';
import RestaurantsPage from './RestaurantsPage';

const kc = vi.hoisted(() => ({}));
vi.mock('keycloak-js', () => ({ default: vi.fn(function Keycloak() { return kc; }) }));

const RESTAURANT = {
  id: '1',
  name: 'La Perla',
  address: { street: 'Via Carrobbio 19', zipCode: '21100', city: 'Varese', province: 'VA', region: 'Lombardia', country: 'Italy' },
  cuisine: 'Pesce',
};

function signInWithRoles(roles) {
  kc.tokenParsed = {
    preferred_username: 'ada',
    resource_access: { 'windfire-restaurants-api': { roles } },
  };
}

async function renderPage() {
  render(<AuthProvider><RestaurantsPage /></AuthProvider>);
  await screen.findByText(RESTAURANT.name);
}

beforeEach(() => {
  Object.assign(kc, {
    authenticated: true,
    token: 'access-1',
    tokenParsed: {},
    init: vi.fn(() => Promise.resolve(true)),
    updateToken: vi.fn(() => Promise.resolve(false)),
    login: vi.fn(),
    logout: vi.fn(),
  });
  vi.spyOn(global, 'fetch').mockImplementation(() => Promise.resolve({
    ok: true,
    status: 200,
    json: () => Promise.resolve([RESTAURANT]),
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

test('calls getToken before fetching and sends the token as a bearer header', async () => {
  signInWithRoles(['restaurants-reader']);
  await renderPage();

  expect(kc.updateToken).toHaveBeenCalledWith(30);
  expect(kc.updateToken.mock.invocationCallOrder[0])
    .toBeLessThan(fetch.mock.invocationCallOrder[0]);
  expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer access-1');
});

test('writers see Add, the Actions column, Edit and Delete', async () => {
  signInWithRoles(['restaurants-reader', 'restaurants-writer']);
  await renderPage();

  expect(screen.getByRole('button', { name: '+ Add Restaurant' })).toBeInTheDocument();
  expect(screen.getByRole('columnheader', { name: 'Actions' })).toBeInTheDocument();
  expect(screen.getByTitle('Edit restaurant')).toBeInTheDocument();
  expect(screen.getByTitle('Delete restaurant')).toBeInTheDocument();
});

test('readers see the list and details but no write actions', async () => {
  signInWithRoles(['restaurants-reader']);
  await renderPage();

  expect(screen.queryByRole('button', { name: '+ Add Restaurant' })).not.toBeInTheDocument();
  expect(screen.queryByRole('columnheader', { name: 'Actions' })).not.toBeInTheDocument();
  expect(screen.queryByTitle('Edit restaurant')).not.toBeInTheDocument();
  expect(screen.queryByTitle('Delete restaurant')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: RESTAURANT.name }));
  expect(screen.getByRole('heading', { name: RESTAURANT.name })).toBeInTheDocument();
});

test('an unreachable API shows a clear message instead of the browser text', async () => {
  signInWithRoles(['restaurants-reader']);
  global.fetch.mockImplementation(() => Promise.reject(new TypeError('Load failed')));
  render(<AuthProvider><RestaurantsPage /></AuthProvider>);

  expect(await screen.findByText(
    'Failed to load restaurants: Cannot reach the Restaurants API (network, certificate or CORS error).'
  )).toBeInTheDocument();
  expect(screen.queryByText(/Load failed/)).not.toBeInTheDocument();
});

describe('add and edit', () => {
  const OTHER = { ...RESTAURANT, id: '2', name: 'Battipalo' };

  // GET returns the list; writes answer like the backend: the sent fields plus the id.
  function mockApi({ list = [RESTAURANT, OTHER], writeStatus = 200 } = {}) {
    global.fetch.mockImplementation((url, { method = 'GET', body } = {}) => {
      if (method === 'GET') {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(list) });
      }
      const id = method === 'PUT' ? url.split('/').pop() : 'generated-id';
      return Promise.resolve({
        ok: writeStatus === 200,
        status: writeStatus,
        statusText: 'Error',
        json: () => Promise.resolve({ ...JSON.parse(body), id }),
      });
    });
  }

  const writes = () => fetch.mock.calls.filter(([, options]) => options.method);
  const editButtons = () => screen.getAllByTitle('Edit restaurant');
  const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  beforeEach(() => {
    signInWithRoles(['restaurants-writer']);
    vi.stubEnv('VITE_RESTAURANTS_URL', 'https://api.example/restaurants');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test('Edit opens the form with the current values, blank where the API has none', async () => {
    mockApi({ list: [{ ...RESTAURANT, phone: null }] });
    await renderPage();
    fireEvent.click(editButtons()[0]);

    expect(screen.getByRole('heading', { name: 'Edit Restaurant' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('La Perla');
    expect(screen.getByLabelText('Name')).toHaveFocus();
    expect(screen.getByLabelText('Street')).toHaveValue('Via Carrobbio 19');
    expect(screen.getByLabelText('Country')).toHaveValue('Italy');
    expect(screen.getByLabelText('Phone Number')).toHaveValue('');
    expect(screen.getByLabelText('Website')).toHaveValue('');
  });

  test('saving an edit sends a PUT and updates only that row', async () => {
    mockApi();
    await renderPage();
    fireEvent.click(editButtons()[0]);
    type('Name', 'La Perla Nera');
    save();

    expect(await screen.findByText('La Perla Nera')).toBeInTheDocument();
    expect(screen.queryByText('La Perla')).not.toBeInTheDocument();
    expect(screen.getByText('Battipalo')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Edit Restaurant' })).not.toBeInTheDocument();

    expect(writes()).toHaveLength(1);
    const [url, options] = writes()[0];
    expect(url).toBe('https://api.example/restaurants/1');
    expect(options.method).toBe('PUT');
    expect(options.headers.Authorization).toBe('Bearer access-1');
    expect(JSON.parse(options.body)).toEqual({
      name: 'La Perla Nera',
      address: RESTAURANT.address,
      cuisine: 'Pesce',
      phone: '', mobile: '', email: '', website: '',
    });
  });

  test('a failed update shows the error and keeps the form and the row', async () => {
    mockApi({ writeStatus: 403 });
    await renderPage();
    fireEvent.click(editButtons()[0]);
    type('Name', 'La Perla Nera');
    save();

    expect(await screen.findByText('You are not authorized to perform this action.')).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('La Perla Nera');
    expect(screen.getByRole('button', { name: 'La Perla' })).toBeInTheDocument();
  });

  test('Cancel sends nothing and the next Add starts empty', async () => {
    mockApi();
    await renderPage();
    fireEvent.click(editButtons()[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: '+ Add Restaurant' }));

    expect(screen.getByRole('heading', { name: 'New Restaurant' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('');
    expect(writes()).toHaveLength(0);
  });

  test('an open edit form blocks other edits and deleting the edited row', async () => {
    mockApi();
    await renderPage();
    fireEvent.click(editButtons()[0]);

    editButtons().forEach((button) => expect(button).toBeDisabled());
    const [deleteEdited, deleteOther] = screen.getAllByTitle('Delete restaurant');
    expect(deleteEdited).toBeDisabled();
    expect(deleteOther).toBeEnabled();
  });

  test('a restaurant just added can be edited with the id from the server', async () => {
    mockApi({ list: [RESTAURANT] });
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: '+ Add Restaurant' }));
    type('Name', 'Taverna');
    type('Cuisine', 'Greek');
    type('Street', 'Via Roma 1');
    type('ZIP Code', '20100');
    type('City', 'Milano');
    save();
    await screen.findByText('Taverna');

    fireEvent.click(editButtons()[1]);
    save();
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[0][1].method).toBe('POST');
    expect(writes()[1][0]).toBe('https://api.example/restaurants/generated-id');
    expect(await screen.findByRole('button', { name: '+ Add Restaurant' })).toBeInTheDocument();
  });
});

describe('pagination', () => {
  const MANY = Array.from({ length: 25 }, (_, i) => ({
    ...RESTAURANT,
    id: String(i + 1),
    name: `Restaurant ${i + 1}`,
  }));

  async function renderMany() {
    signInWithRoles(['restaurants-reader']);
    global.fetch.mockImplementation(() => Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(MANY),
    }));
    render(<AuthProvider><RestaurantsPage /></AuthProvider>);
    await screen.findByText('Restaurant 1');
  }

  const bodyRows = () => screen.getAllByRole('row').length - 1;

  test('shows 10 restaurants per page by default', async () => {
    await renderMany();

    expect(bodyRows()).toBe(10);
    expect(screen.getByText('Showing 1–10 of 25')).toBeInTheDocument();
    expect(screen.getByText('Page 1 of 3')).toBeInTheDocument();
    expect(screen.getByLabelText('Previous page')).toBeDisabled();
    expect(screen.queryByText('Restaurant 11')).not.toBeInTheDocument();
  });

  test('Next and Previous move between pages', async () => {
    await renderMany();

    fireEvent.click(screen.getByLabelText('Next page'));
    expect(screen.getByText('Restaurant 11')).toBeInTheDocument();
    expect(screen.queryByText('Restaurant 1')).not.toBeInTheDocument();
    expect(screen.getByText('Showing 11–20 of 25')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Next page'));
    expect(bodyRows()).toBe(5);
    expect(screen.getByText('Page 3 of 3')).toBeInTheDocument();
    expect(screen.getByLabelText('Next page')).toBeDisabled();

    fireEvent.click(screen.getByLabelText('Previous page'));
    expect(screen.getByText('Page 2 of 3')).toBeInTheDocument();
  });

  test('page size can be set to 20 or 30 and resets to the first page', async () => {
    await renderMany();

    fireEvent.click(screen.getByLabelText('Next page'));
    fireEvent.change(screen.getByLabelText('Rows per page'), { target: { value: '20' } });
    expect(bodyRows()).toBe(20);
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Rows per page'), { target: { value: '30' } });
    expect(bodyRows()).toBe(25);
    expect(screen.getByText('Page 1 of 1')).toBeInTheDocument();
    expect(screen.getByLabelText('Next page')).toBeDisabled();
  });
});

describe('sorting', () => {
  const make = (id, name, street, region, province, cuisine, website) => ({
    id, name, cuisine, website,
    address: { street, zipCode: '20100', city: 'Milano', province, region, country: 'Italy' },
  });
  // Every column gives a different order, so a column wired to the wrong field fails.
  const LIST = [
    make('1', 'Delta', 'Via Roma 10', 'Lazio', 'RM', 'pesce', 'https://c.example'),
    make('2', 'alfa', 'Via Roma 2', 'Veneto', 'MI', 'Carne', null),
    make('3', 'Èlite', 'Corso Italia 1', '', 'VE', 'Pizza', 'https://a.example'),
    make('4', 'Bravo', 'Via Verdi 3', 'Abruzzo', 'AQ', 'Greek', 'https://b.example'),
  ];

  async function renderList(list = LIST, roles = ['restaurants-reader']) {
    signInWithRoles(roles);
    global.fetch.mockImplementation((url, { method = 'GET', body } = {}) => Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(method === 'GET'
        ? list
        : { ...JSON.parse(body), id: method === 'PUT' ? url.split('/').pop() : 'generated-id' }),
    }));
    render(<AuthProvider><RestaurantsPage /></AuthProvider>);
    await screen.findByRole('table');
  }

  const header = (name) => screen.getByRole('columnheader', { name });
  const sortBy = (name) => fireEvent.click(screen.getByRole('button', { name }));
  const names = () => screen.getAllByRole('row').slice(1)
    .map((row) => row.querySelector('.wf-name-link').textContent);

  test('keeps the API order until a header is clicked', async () => {
    await renderList();

    expect(names()).toEqual(['Delta', 'alfa', 'Èlite', 'Bravo']);
    screen.getAllByRole('columnheader').forEach((th) => expect(th).not.toHaveAttribute('aria-sort'));
  });

  test('toggles the direction, and another column starts ascending', async () => {
    await renderList();

    sortBy('Name');
    expect(names()).toEqual(['alfa', 'Bravo', 'Delta', 'Èlite']);
    expect(header('Name')).toHaveAttribute('aria-sort', 'ascending');

    sortBy('Name');
    expect(names()).toEqual(['Èlite', 'Delta', 'Bravo', 'alfa']);
    expect(header('Name')).toHaveAttribute('aria-sort', 'descending');

    sortBy('Cuisine');
    expect(header('Cuisine')).toHaveAttribute('aria-sort', 'ascending');
    expect(header('Name')).not.toHaveAttribute('aria-sort');

    sortBy('Cuisine');
    sortBy('Cuisine');
    expect(header('Cuisine')).toHaveAttribute('aria-sort', 'ascending');
  });

  test.each([
    ['Address', ['Èlite', 'alfa', 'Delta', 'Bravo']],
    ['Region', ['Bravo', 'Delta', 'alfa', 'Èlite']],
    ['Province', ['Bravo', 'alfa', 'Delta', 'Èlite']],
    ['Cuisine', ['alfa', 'Bravo', 'Delta', 'Èlite']],
    ['Website', ['Èlite', 'Bravo', 'Delta', 'alfa']],
  ])('sorts by %s', async (column, expected) => {
    await renderList();
    sortBy(column);
    expect(names()).toEqual(expected);
  });

  test('blank values stay last when descending', async () => {
    await renderList();

    sortBy('Region');
    sortBy('Region');
    expect(names()).toEqual(['alfa', 'Delta', 'Bravo', 'Èlite']);

    sortBy('Website');
    sortBy('Website');
    expect(names()).toEqual(['Delta', 'Bravo', 'Èlite', 'alfa']);
  });

  test('Actions cannot be sorted', async () => {
    await renderList(LIST, ['restaurants-writer']);
    expect(header('Actions').querySelector('button')).toBeNull();
  });

  describe('with several pages', () => {
    const MANY = Array.from({ length: 25 }, (_, i) => ({
      ...RESTAURANT, id: String(i + 1), name: `Restaurant ${i + 1}`,
    }));

    beforeEach(() => vi.stubEnv('VITE_RESTAURANTS_URL', 'https://api.example/restaurants'));
    afterEach(() => vi.unstubAllEnvs());

    const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    test('sorts the whole list and returns to the first page', async () => {
      await renderList(MANY);
      fireEvent.click(screen.getByLabelText('Next page'));
      sortBy('Name');
      sortBy('Name');

      expect(screen.getByText('Page 1 of 3')).toBeInTheDocument();
      expect(names()[0]).toBe('Restaurant 25');
      expect(names()[9]).toBe('Restaurant 16');

      fireEvent.click(screen.getByLabelText('Next page'));
      expect(names()[0]).toBe('Restaurant 15');
    });

    test('shows the page where an added restaurant is sorted', async () => {
      await renderList(MANY, ['restaurants-writer']);
      sortBy('Name');
      fireEvent.click(screen.getByLabelText('Next page'));
      fireEvent.click(screen.getByRole('button', { name: '+ Add Restaurant' }));
      type('Name', 'Aurora');
      type('Cuisine', 'Greek');
      type('Street', 'Via Roma 1');
      type('ZIP Code', '20100');
      type('City', 'Milano');
      save();

      expect(await screen.findByText('Aurora')).toBeInTheDocument();
      expect(screen.getByText('Page 1 of 3')).toBeInTheDocument();
      expect(names()[0]).toBe('Aurora');
    });

    test('shows the page where an edited restaurant is sorted', async () => {
      await renderList(MANY, ['restaurants-writer']);
      sortBy('Name');
      fireEvent.click(screen.getAllByTitle('Edit restaurant')[0]);
      type('Name', 'Zafferano');
      save();

      expect(await screen.findByText('Zafferano')).toBeInTheDocument();
      expect(screen.getByText('Page 3 of 3')).toBeInTheDocument();
    });
  });
});
