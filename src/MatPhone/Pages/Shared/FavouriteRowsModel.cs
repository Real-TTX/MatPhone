using MatPhone.Business;
using Microsoft.AspNetCore.Mvc.Rendering;

namespace MatPhone.Pages;

/// <summary>
/// What the editor of favourites (_FavouriteRows) needs: the id of the control, the prefix of the posted fields, the favourites, the choices of colleagues and
/// groups, and the categories used so far (suggested in the category field).
/// </summary>
public sealed record FavouriteRowsModel(string Id, string Prefix, List<FavouriteInput> Favourites, List<SelectListItem> People, List<SelectListItem> Groups, List<string> Categories);
